import type { BoundingBox2D, ObjectCategory, ObjectPlacement, VlmConfig } from '../types';
import { isIgnoredArchitecturalFeature, isValidObjectCategory, parseVlmRoomHint, parseVlmSpatialHints } from './roomFitter';
import { requestVlm } from './vlmRequest';

/** Long side of the pictures sent for recognition. The model finds less in smaller ones. */
export const RECOGNITION_IMAGE_SIZE = 1280;

/** One object seen in one picture. */
export interface Sighting {
  name: string;
  category: ObjectCategory;
  rawLabel: string;
  confidence: number;
  box: BoundingBox2D;
  placement?: ObjectPlacement;
  /** The vision model's own guess of the distance. */
  distanceM?: number;
  note?: string;
  /** The vision model's idea of how large such a thing usually is [m]. */
  typical?: { width?: number; height?: number };
  thumbnailUrl?: string;
  primaryColor?: string;
  accentColor?: string;
}

export interface RecognitionReply {
  sightings: Sighting[];
  roomType: string;
  summary: string;
  roomHint: { width?: number; depth?: number };
}

function parseSighting(item: any): Sighting | null {
  const name = typeof item?.name === 'string' ? item.name.trim() : '';
  if (!name || isIgnoredArchitecturalFeature(name, String(item.category || ''))) return null;
  const { x, y, w, h } = item.box ?? {};
  if (![x, y, w, h].every((v) => Number.isFinite(v)) || w <= 0 || h <= 0) return null;
  const hints = parseVlmSpatialHints(item);
  return {
    name,
    category: isValidObjectCategory(item.category) ? item.category : 'small_item',
    rawLabel: 'vlm',
    confidence: Number.isFinite(item.confidence) ? item.confidence : 0.75,
    box: { x, y, w, h },
    placement: hints.placement,
    distanceM: hints.distanceM,
    note: typeof item.note === 'string' && item.note.trim() ? item.note.trim() : undefined,
  };
}

const positive = (v: unknown) => (typeof v === 'number' && v > 0 ? v : undefined);

/**
 * Asks where in the picture the one thing is that the user is scanning. `name` is what it was
 * called in earlier pictures. The reply holds no sighting if it is not in this picture.
 */
export async function recognizeTarget(
  vlm: VlmConfig,
  imageDataUrl: string,
  name: string | undefined
): Promise<RecognitionReply> {
  const data = await requestVlm(vlm, {
    frameBase64: imageDataUrl,
    knownObjects: name ? [name] : [],
    scene: 'object',
  });
  const items: any[] = Array.isArray(data.objects) ? data.objects : [];
  return {
    sightings: items.slice(0, 1).map((item) => ({
      name: item.name,
      category: item.category === 'tree' ? 'plant' : isValidObjectCategory(item.category) ? item.category : 'object',
      rawLabel: 'vlm',
      confidence: item.confidence,
      box: item.box,
      typical: { width: positive(item.estWidthM), height: positive(item.estHeightM) },
    })),
    roomType: '',
    summary: typeof data.summary === 'string' ? data.summary.trim() : '',
    roomHint: {},
  };
}

/** Asks the cloud vision model what is in one picture. Throws a readable error on failure. */
export async function recognizeImage(
  vlm: VlmConfig,
  imageDataUrl: string,
  knownObjects: string[]
): Promise<RecognitionReply> {
  const data = await requestVlm(vlm, { frameBase64: imageDataUrl, knownObjects });
  const items: unknown[] = Array.isArray(data.objects) ? data.objects : [];
  return {
    sightings: items.map(parseSighting).filter((s): s is Sighting => s !== null),
    roomType: typeof data.roomType === 'string' ? data.roomType.trim() : '',
    summary: typeof data.summary === 'string' ? data.summary.trim() : '',
    roomHint: parseVlmRoomHint(data),
  };
}
