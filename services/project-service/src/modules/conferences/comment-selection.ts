import { ApiException } from '../../shared/http';
import type { PdfTextSelection } from './conference.types';

/** PDF versions are immutable; normalized rectangles survive resizing and zoom. */
export function parseCommentSelection(
  raw: string | undefined,
  page: number,
  pageCount?: number | null,
): PdfTextSelection | null {
  if (raw === undefined) return null;
  const invalid = (): never => {
    throw new ApiException(
      'VALIDATION_ERROR',
      'The selected PDF passage is invalid. Select the passage to comment on again.',
      400,
    );
  };
  if (raw.length > 20000) return invalid();
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return invalid();
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return invalid();
  const value = data as Record<string, unknown>;
  if (
    Object.keys(value).some((key) => !['quote', 'rects'].includes(key)) ||
    typeof value.quote !== 'string' ||
    !value.quote.trim() ||
    value.quote.length > 4000 ||
    !Array.isArray(value.rects) ||
    !value.rects.length ||
    value.rects.length > 100
  )
    return invalid();
  const rects: PdfTextSelection['rects'] = [];
  for (const item of value.rects as unknown[]) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return invalid();
    const rect = item as Record<string, unknown>;
    if (
      Object.keys(rect).length !== 5 ||
      Object.keys(rect).some((key) => !['page', 'x', 'y', 'width', 'height'].includes(key)) ||
      !Object.values(rect).every((number) => typeof number === 'number' && Number.isFinite(number))
    )
      return invalid();
    const { page: rectPage, x, y, width, height } = rect as PdfTextSelection['rects'][number];
    if (
      !Number.isInteger(rectPage) ||
      rectPage < 1 ||
      rectPage > (pageCount ?? 10000) ||
      x < 0 ||
      x > 1 ||
      y < 0 ||
      y > 1 ||
      width <= 0 ||
      width > 1 ||
      height <= 0 ||
      height > 1 ||
      x + width > 1.000001 ||
      y + height > 1.000001
    )
      return invalid();
    rects.push({ page: rectPage, x, y, width, height });
  }
  if (rects[0].page !== page) return invalid();
  return { quote: value.quote.trim(), rects };
}
