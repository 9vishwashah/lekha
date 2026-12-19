/**
 * The WhatsApp note that asks someone to join. With a personal link they connect in one tap;
 * without one it is signed with your @username so they can find you.
 */
export function inviteMessage(name: string, me: { name: string | null; username: string | null }, origin: string, link?: string) {
  const first = name.trim().split(/\s+/)[0] || "there";
  return [
    `Hi ${first} 👋`,
    "",
    `I've started keeping our accounts on *Lekha*, so we can both see what's paid and what's pending, always up to date. No more checking old chats.`,
    "",
    link ? `Open this to see our account (it’s only for you): ${link}` : `Join free here: ${origin}/sign-up`,
    me.username && !link ? `Then add me as *@${me.username}*.` : "",
    "",
    me.name ? `– ${me.name}` : "",
  ]
    .filter((l, i, a) => l !== "" || (a[i - 1] ?? "") !== "")
    .join("\n")
    .trim();
}
