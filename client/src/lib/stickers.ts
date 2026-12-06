// Built-in chat stickers (original emoji-style set, no external assets).
// IDs are mirrored in the server allowlist (server/src/services/stickers.js).
export interface Sticker { id: string; emoji: string; label: string }

export const STICKERS: Sticker[] = [
  { id: 'heart', emoji: '❤️', label: 'Heart · قلب' },
  { id: 'laugh', emoji: '😂', label: 'Laugh · ضحك' },
  { id: 'love-eyes', emoji: '😍', label: 'Love · حب' },
  { id: 'wow', emoji: '😮', label: 'Wow · واو' },
  { id: 'cry', emoji: '😭', label: 'Cry · عياط' },
  { id: 'angry', emoji: '😡', label: 'Angry · غضب' },
  { id: 'thumbs-up', emoji: '👍', label: 'Like · تمام' },
  { id: 'fire', emoji: '🔥', label: 'Fire · نار' },
  { id: 'party', emoji: '🥳', label: 'Party · احتفال' },
  { id: 'clap', emoji: '👏', label: 'Clap · تصفيق' },
  { id: 'cool', emoji: '😎', label: 'Cool · كول' },
  { id: 'sleepy', emoji: '😴', label: 'Sleepy · نوم' },
  { id: 'cat', emoji: '🐱', label: 'Cat · قطة' },
  { id: 'dog', emoji: '🐶', label: 'Dog · كلب' },
  { id: 'rocket', emoji: '🚀', label: 'Rocket · صاروخ' },
  { id: 'coffee', emoji: '☕', label: 'Coffee · قهوة' },
  { id: 'star', emoji: '⭐', label: 'Star · نجمة' },
  { id: 'check', emoji: '✅', label: 'Done · تم' },
  { id: 'wave', emoji: '👋', label: 'Hi · سلام' },
  { id: 'pray', emoji: '🙏', label: 'Please · يارب' },
  { id: 'muscle', emoji: '💪', label: 'Strong · قوة' },
  { id: 'kiss', emoji: '😘', label: 'Kiss · بوسة' },
  { id: 'thinking', emoji: '🤔', label: 'Thinking · بفكر' },
  { id: 'mind-blown', emoji: '🤯', label: 'Mind blown · مصدوم' },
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
