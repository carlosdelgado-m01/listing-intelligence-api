export const PLACEHOLDER_PHOTO_COUNT = 12;

export function placeholderPhotoPath(n: number): string {
  return `/photos/placeholder-${n}.svg`;
}
