const TAG_RE = /\[DEV\]\[BE\]|\[DEV\]\[FE\]|\[BE\]|\[FE\]|\[FS\]|\[GSW\]/gi

/** Bỏ dấu tiếng Việt, gồm đ/Đ (không tách bằng NFD). */
export function stripVietnamese(input: string): string {
  const replaced = input.replace(/Đ/g, 'D').replace(/đ/g, 'd')
  return replaced.normalize('NFD').replace(/\p{M}+/gu, '')
}

/**
 * Bỏ prefix [DEV][BE] / [DEV][FE] / [BE] / [FE] / [FS] / [GSW],
 * chuyển phần còn lại thành kebab-case ASCII.
 */
export function slugify(summary: string): string {
  const withoutTags = summary.replace(TAG_RE, ' ')
  const ascii = stripVietnamese(withoutTags).toLowerCase()
  return ascii
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
}
