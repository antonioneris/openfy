/** The https address inside a pasted text, or null. Phones share links with words around them. */
export function findLink(text: string): string | null {
  return /https:\/\/\S+/i.exec(text)?.[0].replace(/[.,;:!?)\]>"'”’]+$/, '') ?? null;
}
