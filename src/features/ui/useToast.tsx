import { useEffect, useState } from 'react';

interface Notice {
  message: string;
  undo?: () => void;
}

export function useToast() {
  const [notice, setNotice] = useState<Notice | null>(null);
  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(null), 3500);
    return () => window.clearTimeout(id);
  }, [notice]);

  function notify(message: string, undo?: () => void) {
    setNotice({
      message,
      undo: undo && (() => {
        setNotice(null);
        undo();
      })
    });
  }

  const toast = notice && (
    <div className="player-toast" role="status">
      <span>{notice.message}</span>
      {notice.undo && <button onClick={notice.undo}>Desfazer</button>}
    </div>
  );
  return { notify, toast, notice };
}
