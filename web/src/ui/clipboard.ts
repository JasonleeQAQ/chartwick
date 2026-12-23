export async function writeText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // No clipboard permission (plain http): the old way still works from a user's gesture.
    const el = document.createElement('textarea');
    el.value = text;
    el.style.position = 'fixed';
    document.body.append(el);
    el.select();
    document.execCommand('copy');
    el.remove();
  }
}
