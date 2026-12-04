import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

export type Notify = (text: string) => void;

export type NoticeHostProps = {
  readonly children: ReactNode;
  readonly durationMs?: number;
};

const NoticeContext = createContext<Notify | null>(null);

/**
 * Hosts brief confirmations for everything inside it. The message region stays in the document, so
 * assistive technology announces each new notice without focus moving.
 */
export function NoticeHost({ children, durationMs = 4000 }: NoticeHostProps) {
  const [notice, setNotice] = useState({ id: 0, text: '' });
  const nextId = useRef(1);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const notify = useCallback<Notify>(
    (next) => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      const id = nextId.current++;
      setNotice({ id, text: next });
      if (next !== '') {
        timer.current = setTimeout(() => {
          timer.current = null;
          setNotice((current) => (current.id === id ? { id: current.id, text: '' } : current));
        }, durationMs);
      }
    },
    [durationMs],
  );

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  return (
    <NoticeContext.Provider value={notify}>
      {children}
      <div className="ui-notice" role="status" aria-live="polite" data-visible={notice.text !== ''}>
        {notice.text !== '' ? <span key={notice.id}>{notice.text}</span> : null}
      </div>
    </NoticeContext.Provider>
  );
}

/** Returns a function that shows a brief confirmation. Requires a NoticeHost above. */
export function useNotice(): Notify {
  const notify = useContext(NoticeContext);
  if (!notify) throw new Error('useNotice requires a NoticeHost above it');
  return notify;
}
