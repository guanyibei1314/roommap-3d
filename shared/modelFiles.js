/** Same-origin path prefix the app loads its on-device models from. */
export const MODEL_PROXY_PREFIX = '/hf/';

const MODEL_FILE_RE =
  /^(?:onnx-community\/depth-anything-v2-small|Xenova\/yolos-tiny)\/resolve\/main\/(?:config\.json|preprocessor_config\.json|onnx\/model_quantized\.onnx)$/;

/**
 * Maps a request path to the Hugging Face file behind it, or `null`. Only the files the app
 * itself needs are served, so this cannot be used as a general-purpose proxy.
 */
export function resolveModelFile(pathname) {
  if (!pathname.startsWith(MODEL_PROXY_PREFIX)) return null;
  const file = pathname.slice(MODEL_PROXY_PREFIX.length);
  return MODEL_FILE_RE.test(file) ? `https://huggingface.co/${file}` : null;
}

/** Lets the browser run the depth model on several CPU threads (needs SharedArrayBuffer). */
export const CROSS_ORIGIN_ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
};
