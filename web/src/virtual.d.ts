/** Where the texts are that the build took out of the code (texts-apart.ts); empty in tests and in development. */
declare module 'virtual:texts' {
  const files: Partial<Record<'first' | 'later', Record<'en' | 'zh', string>>>;
  export default files;
}
