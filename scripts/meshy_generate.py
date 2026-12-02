#!/usr/bin/env python3
"""Generate the scene's assets with the Meshy API — one task per asset, never a group.

    set -a; . ./.env; set +a                 # MESHY_API_KEY=msy_...   (the key is read ONLY from the environment)
    python3 scripts/meshy_generate.py --status
    python3 scripts/meshy_generate.py                         # everything in the manifest, by priority, until the cap
    python3 scripts/meshy_generate.py --only tree_pine_dark_B,rock_medium_C
    python3 scripts/meshy_generate.py --category rocks --variants 2
    python3 scripts/meshy_generate.py --stage preview         # shapes only (cheap); look at them; then --stage refine
    python3 scripts/meshy_generate.py --retry bush_leafy_C [--prompt-append "taller"]
    python3 scripts/meshy_generate.py --cap 5000              # raise the credit cap for this run

Flow per asset:  preview (shape)  ->  automatic geometry check  ->  refine (PBR textures, GLB)  ->  files on disk.
Everything is resumable: a task that exists is never created again; a run can be stopped and started at any point.
Credits: a hard cap (--cap, else manifest "credit_cap", else 3000) checked under a file lock before every task is
created; the real cost is measured from the account balance and written to assets-src/credits_log.jsonl.

API facts used here were checked against the live API on 2026-12-02 (assets-src/meshy_api_probe.md) and against
Meshy's official clients (assets-src/meshy_api_reference.md).  Exit codes: 0 done, 3 tasks still running (run again),
4 stopped by the credit cap / the balance / a 402.
"""
import argparse, fcntl, json, os, random, struct, sys, time, urllib.error, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = "https://api.meshy.ai"
T2M = "/openapi/v2/text-to-3d"
COST = {"preview": {"meshy-t2.5": 5, "meshy-t2": 5, "meshy-6-lite": 5, "*": 20}, "refine": 10}     # credits (measured)
DONE, BAD = ("SUCCEEDED",), ("FAILED", "CANCELED", "EXPIRED")
MULTI_OK = ("plants", )                       # categories that may legitimately consist of several pieces
MAX_ATTEMPTS = 3


class Stop(Exception):
    pass


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


class Api:
    def __init__(self, base, key):
        self.base, self.key = base.rstrip("/"), key

    def call(self, method, path, body=None, timeout=90, retry_get=4):
        """Returns (status, json | text). GETs are retried on network errors / 5xx / 429; POSTs are never
        retried blindly (a POST that timed out may have created — and charged — a task)."""
        url = self.base + path
        for n in range(retry_get if method == "GET" else 1):
            req = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body is not None else None,
                                         headers={"Authorization": "Bearer " + self.key, "Content-Type": "application/json"})
            try:
                with urllib.request.urlopen(req, timeout=timeout) as r:
                    raw = r.read()
                    return r.status, (json.loads(raw) if raw else None)
            except urllib.error.HTTPError as e:
                text = e.read().decode("utf-8", "replace")[:600].replace(self.key, "***")
                if method == "GET" and (e.code == 429 or e.code >= 500) and n + 1 < retry_get:
                    time.sleep(float(e.headers.get("Retry-After") or 0) or min(30, 2 ** n * 2 + random.random()))
                    continue
                return e.code, text
            except Exception as e:            # network
                if method == "GET" and n + 1 < retry_get:
                    time.sleep(2 ** n + random.random())
                    continue
                return 0, str(e).replace(self.key, "***")
        return 0, "unreachable"

    def balance(self):
        st, d = self.call("GET", "/openapi/v1/balance")
        return d.get("balance") if st == 200 and isinstance(d, dict) else None


def fetch(url, path):
    if os.path.exists(path) and os.path.getsize(path) > 0:
        return
    tmp = path + ".part"
    with urllib.request.urlopen(url, timeout=600) as r, open(tmp, "wb") as f:      # signed URL: no auth header
        while True:
            chunk = r.read(1 << 16)
            if not chunk:
                break
            f.write(chunk)
    os.replace(tmp, path)


# ---------------------------------------------------------------- automatic check of a preview's geometry
def read_glb(path):
    """positions (list of xyz) and triangle indices of a plain GLB (no Draco/meshopt). None if it cannot be read."""
    try:
        data = open(path, "rb").read()
        if data[:4] != b"glTF":
            return None
        jl = struct.unpack_from("<I", data, 12)[0]
        gl = json.loads(data[20:20 + jl])
        bo = 20 + jl + 8
        if gl.get("extensionsRequired"):
            return None
        pos, idx = [], []
        for mesh in gl.get("meshes", []):
            for prim in mesh["primitives"]:
                base = len(pos)
                a = gl["accessors"][prim["attributes"]["POSITION"]]
                bv = gl["bufferViews"][a["bufferView"]]
                off = bo + bv.get("byteOffset", 0) + a.get("byteOffset", 0)
                stride = bv.get("byteStride", 12)
                for i in range(a["count"]):
                    pos.append(struct.unpack_from("<3f", data, off + i * stride))
                if "indices" in prim:
                    a = gl["accessors"][prim["indices"]]
                    bv = gl["bufferViews"][a["bufferView"]]
                    off = bo + bv.get("byteOffset", 0) + a.get("byteOffset", 0)
                    fmt = {5121: "B", 5123: "H", 5125: "I"}[a["componentType"]]
                    idx += [base + v for v in struct.unpack_from("<%d%s" % (a["count"], fmt), data, off)]
                else:
                    idx += list(range(base, base + a["count"]))
        return pos, idx
    except Exception:
        return None


def check_preview(path, asset):
    """Cheap sanity checks before texture credits are spent. Returns {ok, reasons, ...}."""
    g = read_glb(path)
    if not g:
        return {"ok": True, "reasons": ["unparsed (compressed file): not checked"]}
    pos, idx = g
    tris = len(idx) // 3
    exp = asset.get("expect", {})
    reasons = []
    if tris < exp.get("min_tris", 300):
        reasons.append("only %d triangles" % tris)
    xs, ys, zs = [p[0] for p in pos], [p[1] for p in pos], [p[2] for p in pos]
    w, h, d = max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs)
    wide = max(w, d, 1e-6)
    # aspect
    a = exp.get("aspect")
    if a == "tall" and h < 1.15 * wide: reasons.append("expected tall, got %.2f x %.2f" % (wide, h))
    if a == "flat" and h > 0.75 * wide: reasons.append("expected flat, got %.2f x %.2f" % (wide, h))
    if a == "long" and max(w, d) < 1.6 * h: reasons.append("expected long, got %.2f long x %.2f high" % (max(w, d), h))
    # connected pieces (positions welded on a grid)
    q = max(wide, h) * 1e-4 or 1e-6
    key, parent = {}, []
    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    vid = []
    for p in pos:
        k = (round(p[0] / q), round(p[1] / q), round(p[2] / q))
        if k not in key:
            key[k] = len(parent); parent.append(len(parent))
        vid.append(key[k])
    for t in range(0, len(idx) - 2, 3):
        a0, b0, c0 = find(vid[idx[t]]), find(vid[idx[t + 1]]), find(vid[idx[t + 2]])
        parent[b0] = a0; parent[find(c0)] = a0
    count = {}
    for t in range(0, len(idx) - 2, 3):
        r = find(vid[idx[t]]); count[r] = count.get(r, 0) + 1
    parts = sorted(count.values(), reverse=True)
    if len(parts) > 1 and parts[1] > 0.08 * tris and asset.get("category") not in MULTI_OK and not asset.get("keep_parts"):
        reasons.append("%d separate pieces (second holds %d %% of the triangles): more than one object?" % (len(parts), 100 * parts[1] // tris))
    # an accidental ground plane: the lowest tenth of the height is much wider than everything above it
    y0 = min(ys); low = [p for p in pos if p[1] < y0 + 0.1 * h]; rest = [p for p in pos if p[1] >= y0 + 0.1 * h]
    if low and rest and a != "flat":
        lw = max(max(p[0] for p in low) - min(p[0] for p in low), max(p[2] for p in low) - min(p[2] for p in low))
        rw = max(max(p[0] for p in rest) - min(p[0] for p in rest), max(p[2] for p in rest) - min(p[2] for p in rest))
        if lw > 1.3 * rw:
            reasons.append("a wide slab at the bottom (%.2f vs %.2f): a ground plane?" % (lw, rw))
    return {"ok": not reasons, "reasons": reasons, "triangles": tris, "size": [round(w, 3), round(h, 3), round(d, 3)], "pieces": len(parts)}


# ---------------------------------------------------------------- state, credits
def asset_dir(root, aid): return os.path.join(root, "assets-src", "raw", aid)

def load_state(root, aid):
    p = os.path.join(asset_dir(root, aid), "state.json")
    return json.load(open(p)) if os.path.exists(p) else {"id": aid, "attempts": []}

def save_state(root, st):
    d = asset_dir(root, st["id"]); os.makedirs(d, exist_ok=True)
    tmp = os.path.join(d, "state.json.tmp"); json.dump(st, open(tmp, "w"), indent=1); os.replace(tmp, os.path.join(d, "state.json"))

def spent(root):
    p = os.path.join(root, "assets-src", "credits_log.jsonl")
    return sum(json.loads(l).get("cost", 0) for l in open(p)) if os.path.exists(p) else 0

def create_task(api, root, cap, asset, attempt, op, body, table_cost):
    """Create one paid task under the credit lock. Returns the task id, or raises Stop when the cap / balance / a 402 says no."""
    os.makedirs(os.path.join(root, "assets-src"), exist_ok=True)
    with open(os.path.join(root, "assets-src", "credits.lock"), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        used, bal = spent(root), api.balance()
        if used + table_cost > cap:
            raise Stop("credit cap: %d spent + %d would pass the cap of %d" % (used, table_cost, cap))
        if bal is not None and bal < table_cost:
            raise Stop("balance: %d credits left, %s of %s needs %d" % (bal, op, asset["id"], table_cost))
        st, res = api.call("POST", T2M, body)
        if st == 402:
            raise Stop("402 from Meshy (no credits, or the plan has no API access): " + str(res)[:200])
        if st == 429:
            raise Stop("429 from Meshy (queue full / rate limit) — run again in a minute: " + str(res)[:200])
        tid = (res.get("result") or res.get("id")) if isinstance(res, dict) else None
        if not tid:
            raise RuntimeError("%s %s: HTTP %s %s" % (asset["id"], op, st, str(res)[:300]))
        time.sleep(1.5)
        after = api.balance()
        cost, src = table_cost, "table"
        if bal is not None and after is not None and 0 < bal - after <= 4 * table_cost:
            cost, src = bal - after, "delta"
        with open(os.path.join(root, "assets-src", "credits_log.jsonl"), "a") as f:
            f.write(json.dumps({"ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "asset": asset["id"], "attempt": attempt, "op": op,
                                "task_id": tid, "cost": cost, "cost_source": src, "balance_after": after}) + "\n")
        log("%-22s %-8s created %s  (%d credits; %d spent of %d)" % (asset["id"], op, tid, cost, used + cost, cap))
        return tid, cost


def step(api, root, m, asset, args, cap):
    """Advance one asset as far as it can go right now. Returns 'done' | 'running' | 'rejected' | 'failed' | 'waiting'."""
    st = load_state(root, asset["id"])
    if not st["attempts"]:
        st["attempts"].append({"n": 1})
    at = st["attempts"][-1]
    d = os.path.join(asset_dir(root, asset["id"]), "attempt%d" % at["n"]); os.makedirs(d, exist_ok=True)
    prompt = asset["prompt"] + ((" " + at["prompt_append"]) if at.get("prompt_append") else "")
    # ---- preview
    pv = at.get("preview")
    if not pv:
        body = {"mode": "preview", "prompt": prompt}; body.update(m.get("defaults", {})); body.update(asset.get("api", {}))
        model = body.get("ai_model", m.get("ai_model", "latest")); body.setdefault("ai_model", model)
        tid, cost = create_task(api, root, cap, asset, at["n"], "preview", body, COST["preview"].get(model, COST["preview"]["*"]))
        at["preview"] = pv = {"task_id": tid, "status": "PENDING", "cost": cost, "body": body}; at["prompt"] = prompt; save_state(root, st)
    if pv["status"] not in DONE + BAD:
        code, t = api.call("GET", T2M + "/" + pv["task_id"])
        if code == 200:
            pv["status"] = t["status"]; pv["progress"] = t.get("progress")
            if t["status"] in DONE:
                fetch(t["model_urls"]["glb"], os.path.join(d, "preview.glb"))
                if t.get("thumbnail_url"): fetch(t["thumbnail_url"], os.path.join(d, "preview_thumb.png"))
                at["preview_qc"] = check_preview(os.path.join(d, "preview.glb"), asset)
                log("%-22s preview ready; check: %s" % (asset["id"], "ok" if at["preview_qc"]["ok"] else "REJECTED — " + "; ".join(at["preview_qc"]["reasons"])))
            elif t["status"] in BAD:
                pv["error"] = t.get("task_error")
            save_state(root, st)
    if pv["status"] in BAD: return "failed"
    if pv["status"] not in DONE: return "running"
    if args.stage == "preview": return "waiting"
    if not at.get("preview_qc", {}).get("ok", True) and not args.force_refine: return "rejected"
    # ---- refine
    rf = at.get("refine")
    if not rf:
        body = {"mode": "refine", "preview_task_id": pv["task_id"]}; body.update(m.get("refine_defaults", {"enable_pbr": True, "target_formats": ["glb"]}))
        body.pop("texture_resolution", None) if body.get("texture_resolution") == "2k" else None          # 2k is the default
        img = args.texture_image or asset.get("texture_image")
        if img:
            import base64
            body["texture_image_url"] = "data:image/png;base64," + base64.b64encode(open(os.path.join(root, img) if not os.path.isabs(img) else img, "rb").read()).decode()
        else:
            body["texture_prompt"] = asset["texture_prompt"]
        tid, cost = create_task(api, root, cap, asset, at["n"], "refine", body, COST["refine"])
        body = dict(body); body.pop("texture_image_url", None)
        at["refine"] = rf = {"task_id": tid, "status": "PENDING", "cost": cost, "body": body}; at["texture_prompt"] = asset["texture_prompt"]; save_state(root, st)
    if rf["status"] not in DONE + BAD:
        code, t = api.call("GET", T2M + "/" + rf["task_id"])
        if code == 200:
            rf["status"] = t["status"]; rf["progress"] = t.get("progress")
            if t["status"] in DONE:
                fetch(t["model_urls"]["glb"], os.path.join(d, "model.glb"))
                if t.get("thumbnail_url"): fetch(t["thumbnail_url"], os.path.join(d, "thumbnail.png"))
                tu = t.get("texture_urls") or []; tu = tu if isinstance(tu, list) else [tu]
                os.makedirs(os.path.join(d, "textures"), exist_ok=True)
                for i, tx in enumerate(tu):
                    for k, u in tx.items():
                        if u: fetch(u, os.path.join(d, "textures", k + ("" if i == 0 else str(i)) + ".png"))
                import shutil
                root_d = asset_dir(root, asset["id"])
                shutil.copy(os.path.join(d, "model.glb"), os.path.join(root_d, "model.glb"))
                if os.path.exists(os.path.join(d, "thumbnail.png")): shutil.copy(os.path.join(d, "thumbnail.png"), os.path.join(root_d, "thumbnail.png"))
                json.dump({"id": asset["id"], "attempt": at["n"], "preview_task_id": pv["task_id"], "refine_task_id": rf["task_id"], "prompt": at.get("prompt"),
                           "texture_prompt": at.get("texture_prompt"), "credits": pv.get("cost", 0) + rf.get("cost", 0), "consumed_credits_reported": t.get("consumed_credits"),
                           "expires_at": t.get("expires_at"), "note": "Meshy keeps the files for about 3 days after the task; they are saved here."},
                          open(os.path.join(root_d, "task.json"), "w"), indent=1)
                st["accepted"] = at["n"]; log("%-22s refine ready -> assets-src/raw/%s/model.glb" % (asset["id"], asset["id"]))
            elif t["status"] in BAD:
                rf["error"] = t.get("task_error")
            save_state(root, st)
    if rf["status"] in BAD: return "failed"
    return "done" if rf["status"] in DONE else "running"


def status_table(api, root, m):
    print("%-24s %-3s %-12s %-10s %-12s %s" % ("asset", "try", "preview", "check", "refine", "credits"))
    for a in m["assets"]:
        st = load_state(root, a["id"])
        if not st["attempts"]:
            print("%-24s  -  (not generated)" % a["id"]); continue
        t = st["attempts"][-1]; pv, rf, qc = t.get("preview", {}), t.get("refine", {}), t.get("preview_qc")
        cr = sum((x.get("preview", {}).get("cost", 0) + x.get("refine", {}).get("cost", 0)) for x in st["attempts"])
        print("%-24s %-3d %-12s %-10s %-12s %d" % (a["id"], t["n"], pv.get("status", "-"), "-" if qc is None else ("ok" if qc["ok"] else "rejected"), rf.get("status", "-"), cr))
    print("spent (log): %d credits;  live balance: %s" % (spent(root), api.balance() if api else "?"))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only"); ap.add_argument("--category"); ap.add_argument("--variants", type=int)
    ap.add_argument("--stage", choices=["preview", "refine", "all"], default="all")
    ap.add_argument("--cap", type=int); ap.add_argument("--retry"); ap.add_argument("--prompt-append")
    ap.add_argument("--force-refine", action="store_true"); ap.add_argument("--texture-image")
    ap.add_argument("--max-wait", type=int, default=1500); ap.add_argument("--concurrency", type=int, default=4)
    ap.add_argument("--status", action="store_true"); ap.add_argument("--root", default=ROOT); ap.add_argument("--base-url", default=BASE)
    args = ap.parse_args()
    root = args.root
    m = json.load(open(os.path.join(root, "assets-src", "manifest.json")))
    key = os.environ.get("MESHY_API_KEY")
    if not key:
        sys.exit("MESHY_API_KEY is not set (put it in .env, then: set -a; . ./.env; set +a)")
    api = Api(args.base_url, key)
    if args.status:
        status_table(api, root, m); return 0
    cap = args.cap or m.get("credit_cap") or 3000
    assets = sorted(m["assets"], key=lambda a: (a.get("priority", 99), a["id"]))
    if args.only: assets = [a for a in assets if a["id"] in args.only.split(",")]
    if args.category: assets = [a for a in assets if a["category"] == args.category]
    if args.variants:                                    # at most N per variant group (ids that differ only in the last letter)
        seen = {}; keep = []
        for a in sorted(assets, key=lambda a: a["id"]):
            g = a["id"].rsplit("_", 1)[0]; seen[g] = seen.get(g, 0) + 1
            if seen[g] <= args.variants: keep.append(a["id"])
        assets = [a for a in assets if a["id"] in keep]
    if args.retry:
        a = next(x for x in m["assets"] if x["id"] == args.retry); st = load_state(root, a["id"])
        if len(st["attempts"]) >= MAX_ATTEMPTS: sys.exit("%s already had %d attempts" % (a["id"], MAX_ATTEMPTS))
        st["attempts"].append({"n": len(st["attempts"]) + 1, "prompt_append": args.prompt_append}); st.pop("accepted", None); save_state(root, st); assets = [a]
    t0, result, stopped = time.time(), {}, None
    pending = list(assets); active = []
    while pending or active:
        while pending and len(active) < args.concurrency and not stopped: active.append(pending.pop(0))
        for a in list(active):
            try:
                r = step(api, root, m, a, args, cap)
            except Stop as e:
                stopped = str(e); log("STOP:", stopped); r = "not generated"
            except Exception as e:
                log("%-22s error: %s" % (a["id"], str(e)[:300])); r = "failed"
            if r != "running": result[a["id"]] = r; active.remove(a)
        if stopped:
            for a in pending: result[a["id"]] = "not generated"
            pending = []
        if active:
            if time.time() - t0 > args.max_wait:
                for a in active: result[a["id"]] = "running"
                log("still running after %d s — run the same command again to continue" % args.max_wait); break
            time.sleep(min(20, 5 + (time.time() - t0) / 30) + random.random())
    print(); [print("  %-24s %s" % (k, v)) for k, v in result.items()]
    print("spent (log): %d of %d credits" % (spent(root), cap))
    return 4 if stopped else 3 if "running" in result.values() else 0


if __name__ == "__main__":
    sys.exit(main())
