/* One place that knows how the scene's models are packed.
   Every rebuilt asset is a GLB with meshopt-compressed geometry and KTX2 (Basis) textures; the older models are Draco.
   makeLoader(renderer) returns a GLTFLoader that reads all of them. */
import { GLTFLoader } from '../../vendor/GLTFLoader.js';
import { DRACOLoader } from '../../vendor/DRACOLoader.js';
import { KTX2Loader } from '../../vendor/KTX2Loader.js';
import { MeshoptDecoder } from '../../vendor/meshopt_decoder.module.js';

let shared = null;
export function makeLoader(renderer) {
  if (shared && shared.renderer === renderer) return shared.loader;
  const draco = new DRACOLoader().setDecoderPath(new URL('../../vendor/draco/', import.meta.url).href);
  const ktx2 = new KTX2Loader().setTranscoderPath(new URL('../../vendor/basis/', import.meta.url).href).detectSupport(renderer);
  const loader = new GLTFLoader().setDRACOLoader(draco).setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
  shared = { renderer, loader, ktx2, draco };
  return loader;
}
/* model(path) resolves a path under /public/models/ from wherever the page is */
export const MODELS = new URL('../../../public/models/', import.meta.url).href;
export function loadModel(renderer, rel) { return makeLoader(renderer).loadAsync(MODELS + rel); }
/* a KTX2 texture on its own (the terrain's painted ground) */
export function loadTexture(renderer, rel) { makeLoader(renderer); return shared.ktx2.loadAsync(MODELS + rel); }
