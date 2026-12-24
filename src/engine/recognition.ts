import type { BoundingBox2D, ObjectCategory, ObjectPlacement, VlmConfig } from '../types';
import { isIgnoredArchitecturalFeature, isValidObjectCategory, parseVlmRoomHint, parseVlmSpatialHints } from './roomFitter';
import { requestVlm } from './vlmRequest';

/** Long side of the pictures sent for recognition. */
export const RECOGNITION_IMAGE_SIZE = 768;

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
  thumbnailUrl?: string;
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
