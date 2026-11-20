import { parseCommentSelection } from '../src/modules/conferences/comment-selection';

const rect = { page: 1, x: 0.2, y: 0.3, width: 0.4, height: 0.02 };
const selection = { quote: '  Selected sentence  ', rects: [rect, { ...rect, page: 2, y: 0.1 }] };
describe('PDF comment selections', () => {
  it('keeps legacy point comments and persists normalized multi-page selections', () => {
    expect(parseCommentSelection(undefined, 1, 2)).toBeNull();
    expect(parseCommentSelection(JSON.stringify(selection), 1, 2)).toEqual({
      ...selection,
      quote: 'Selected sentence',
    });
  });
  it.each([
    'not json',
    'null',
    '[]',
    JSON.stringify({ quote: '', rects: [rect] }),
    JSON.stringify({ ...selection, quote: 'a'.repeat(4001) }),
    JSON.stringify({ ...selection, rects: [] }),
    JSON.stringify({ ...selection, rects: Array(101).fill(rect) }),
    JSON.stringify({ ...selection, extra: true }),
    JSON.stringify({ ...selection, rects: [{ ...rect, x: -0.1 }] }),
    JSON.stringify({ ...selection, rects: [{ ...rect, x: 0.9, width: 0.2 }] }),
    JSON.stringify({ ...selection, rects: [{ ...rect, width: 0 }] }),
    JSON.stringify({ ...selection, rects: [{ ...rect, width: 1.0000001 }] }),
    JSON.stringify({ ...selection, rects: [{ ...rect, page: 3 }] }),
    JSON.stringify({ ...selection, rects: [{ ...rect, page: 2 }] }),
    JSON.stringify({ ...selection, rects: [{ ...rect, x: '0.2' }] }),
    JSON.stringify({ ...selection, rects: [{ ...rect, x: null }] }),
  ])('rejects invalid or out-of-version anchors: %s', (value) => {
    expect(() => parseCommentSelection(value, 1, 2)).toThrow('The selected PDF passage is invalid.');
  });
});
