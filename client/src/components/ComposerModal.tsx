import type { Post } from '../lib/types'
import { Modal } from './ui'
import ComposerForm from './ComposerForm'

/** Facebook-style "Create post" dialog. */
export default function ComposerModal({
  onClose, onPosted, quotePost,
}: {
  onClose: () => void
  onPosted?: (p: Post) => void
  quotePost?: Post | null
}) {
  return (
    <Modal title={quotePost ? 'Quote post' : 'Create post'} onClose={onClose} wide>
      <div className="animate-fade-in">
        <ComposerForm
          quotePost={quotePost}
          autoFocus
          // Close the moment the upload starts — the top progress bar
          // tracks it and a toast confirms when it lands.
          onSubmitStart={() => onClose()}
          onPosted={(p) => { onPosted?.(p); onClose() }}
        />
      </div>
    </Modal>
  )
}
