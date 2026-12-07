// Built-in chat stickers (original emoji-style set, no external assets).
// IDs are mirrored in the server allowlist (server/src/services/stickers.js).
export interface Sticker { id: string; emoji: string; label: string }

export const STICKERS: Sticker[] = [
  { id: 'heart', emoji: '❤️', label: 'Heart' },
  { id: 'laugh', emoji: '😂', label: 'Laugh' },
  { id: 'love-eyes', emoji: '😍', label: 'Love' },
  { id: 'wow', emoji: '😮', label: 'Wow' },
  { id: 'cry', emoji: '😭', label: 'Cry' },
  { id: 'angry', emoji: '😡', label: 'Angry' },
  { id: 'thumbs-up', emoji: '👍', label: 'Like' },
  { id: 'fire', emoji: '🔥', label: 'Fire' },
  { id: 'party', emoji: '🥳', label: 'Party' },
  { id: 'clap', emoji: '👏', label: 'Clap' },
  { id: 'cool', emoji: '😎', label: 'Cool' },
  { id: 'sleepy', emoji: '😴', label: 'Sleepy' },
  { id: 'cat', emoji: '🐱', label: 'Cat' },
  { id: 'dog', emoji: '🐶', label: 'Dog' },
  { id: 'rocket', emoji: '🚀', label: 'Rocket' },
  { id: 'coffee', emoji: '☕', label: 'Coffee' },
  { id: 'star', emoji: '⭐', label: 'Star' },
  { id: 'check', emoji: '✅', label: 'Done' },
  { id: 'wave', emoji: '👋', label: 'Hi' },
  { id: 'pray', emoji: '🙏', label: 'Please' },
  { id: 'muscle', emoji: '💪', label: 'Strong' },
  { id: 'kiss', emoji: '😘', label: 'Kiss' },
  { id: 'thinking', emoji: '🤔', label: 'Thinking' },
  { id: 'mind-blown', emoji: '🤯', label: 'Mind blown' },
]

export const stickerEmoji = (id?: string | null): string =>
  STICKERS.find((s) => s.id === id)?.emoji ?? '💬'

export const EMOJIS = [
  '😀', '😂', '🤣', '😊', '😍', '😘', '😎', '🤩', '🥳', '😴',
  '🤔', '😮', '😢', '😭', '😡', '🥺', '😅', '🙃', '😉', '🤗',
  '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '💔', '💯', '✨',
  '👍', '👎', '👏', '🙏', '💪', '👋', '✌️', '🤞', '👌', '🫶',
  '🔥', '⭐', '🎉', '🎁', '☕', '🍕', '⚽', '🎮', '🎵', '🚀',
]
