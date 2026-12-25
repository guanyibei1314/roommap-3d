/** Same-origin path prefix the app loads its on-device models from. */
export const MODEL_PROXY_PREFIX = '/hf/';

export const DEPTH_MODEL_ID = 'Rishabh12j/depth-anything-v2-metric-indoor-small-ONNX';
/** Pinned, so that nobody can swap the file behind the app's back. */
export const DEPTH_MODEL_REVISION = '9997d351b740748a0e9d6fa9ccd307a2d7553732';

const MODEL_FOLDERS = [`${DEPTH_MODEL_ID}/resolve/${DEPTH_MODEL_REVISION}/`, 'Xenova/yolos-tiny/resolve/main/'];
const MODEL_FILES = ['config.json', 'preprocessor_config.json', 'onnx/model_quantized.onnx'];

/**
 * Maps a request path to the Hugging Face file behind it, or `null`. Only the files the app
 * itself needs are served, so this cannot be used as a general-purpose proxy.
 */
export function resolveModelFile(pathname) {
  if (!pathname.startsWith(MODEL_PROXY_PREFIX)) return null;
  const file = pathname.slice(MODEL_PROXY_PREFIX.length);
  const isKnown = MODEL_FOLDERS.some((folder) => MODEL_FILES.some((name) => file === folder + name));
  return isKnown ? `https://huggingface.co/${file}` : null;
}

/** Lets the browser run the depth model on several CPU threads (needs SharedArrayBuffer). */
export const CROSS_ORIGIN_ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
};

/** Files the build names after their content, so they never change. */
export const HASHED_FILE_RE = /^\/assets\/[^/]+-[\w-]{8}\.(?:js|css)$/;
