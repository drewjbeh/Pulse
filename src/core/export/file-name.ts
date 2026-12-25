/** A title as a file name: without the characters a file system takes as a path or refuses. */
export const safeFileName = (name: string): string =>
  // eslint-disable-next-line no-control-regex
  name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
