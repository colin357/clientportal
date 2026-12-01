'use client';

// Review thread for one scheduled post (a calendarEvents document).
// Clients see "Looks good" / "Request a change"; the team sees "Reply" /
// "Mark updated". Everything goes through /api/portal/comments so the
// admin text alert and our scripts see the same data. The parent passes
// the live event (from the onSnapshot listener), so new comments appear
// without a reload.

import React, { useState } from 'react';
import { Check, MessageSquare, Pencil, RefreshCw } from 'lucide-react';

type Comment = {
  id: string;
  text: string;
  action: string;
  authorName: string;
  authorRole: 'client' | 'team';
  createdAt: string;
};

type Props = {
  event: any;
  viewerName: string;
  viewerRole: 'client' | 'team';
};

export function reviewBadge(status?: string | null) {
  if (status === 'approved') return { label: 'Approved', className: 'bg-green-100 text-green-800', icon: '✓' };
  if (status === 'changes_requested') return { label: 'Change requested', className: 'bg-amber-100 text-amber-800', icon: '✎' };
  if (status === 'updated') return { label: 'Updated, please re-check', className: 'bg-blue-100 text-blue-800', icon: '↻' };
  return null;
}

const ACTION_LABEL: Record<string, string> = {
  approve: 'Looks good',
  request_changes: 'Requested a change',
  updated: 'Updated the post',
  comment: '',
};

function formatTime(iso: string) {
  const d = new Date(iso);
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export default function PostReview({ event, viewerName, viewerRole }: Props) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [showBox, setShowBox] = useState(false);

  const comments: Comment[] = [...(event.comments || [])].sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
  const badge = reviewBadge(event.reviewStatus);
  const isClient = viewerRole === 'client';

  const send = async (action: string) => {
    if ((action === 'request_changes' || action === 'comment') && !text.trim()) {
      setError(isClient ? 'Tell us what you would like changed.' : 'Write a reply first.');
      setShowBox(true);
      return;
    }
    setBusy(action);
    setError('');
    try {
      const res = await fetch('/api/portal/comments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId: event.id, action, text: text.trim(), authorName: viewerName, authorRole: viewerRole }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not save. Please try again.');
      setText('');
      setShowBox(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="border-t pt-4">
      <div className="flex items-center justify-between mb-3">
        <p className="text-sm text-gray-500 font-medium flex items-center gap-1.5">
          <MessageSquare className="w-4 h-4" /> {isClient ? 'Your review' : 'Client review'}
        </p>
        {badge && <span className={`px-2.5 py-0.5 rounded-full text-xs font-medium ${badge.className}`}>{badge.icon} {badge.label}</span>}
      </div>

      {comments.length > 0 && (
        <div className="space-y-2 mb-3 max-h-56 overflow-y-auto">
          {comments.map((c) => (
            <div key={c.id} className={`rounded-lg px-3 py-2 text-sm ${c.authorRole === 'team' ? 'bg-blue-50 ml-6' : 'bg-gray-50 mr-6'}`}>
              <div className="flex justify-between gap-2 text-xs text-gray-500 mb-0.5">
                <span className="font-medium text-gray-700">
                  {c.authorRole === 'team' ? 'Own It Social' : c.authorName}
                  {ACTION_LABEL[c.action] && <span className="font-normal text-gray-500"> · {ACTION_LABEL[c.action]}</span>}
                </span>
                <span>{c.createdAt ? formatTime(c.createdAt) : ''}</span>
              </div>
              {c.text && <p className="text-gray-800 whitespace-pre-wrap">{c.text}</p>}
            </div>
          ))}
        </div>
      )}

      {(showBox || !isClient) && (
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={isClient ? 'What would you like changed? (text, photo, caption, timing...)' : 'Reply to the client'}
          className="w-full px-3 py-2 border rounded-lg text-sm mb-2"
          rows={3}
          autoFocus={isClient}
        />
      )}
      {error && <p className="text-sm text-red-600 mb-2">{error}</p>}

      <div className="flex flex-wrap gap-2">
        {isClient ? (
          <>
            {event.reviewStatus !== 'approved' && !showBox && (
              <button
                onClick={() => send('approve')}
                disabled={!!busy}
                className="flex items-center gap-1.5 px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 text-sm font-medium disabled:opacity-50"
              >
                <Check className="w-4 h-4" /> {busy === 'approve' ? 'Saving...' : 'Looks good'}
              </button>
            )}
            {showBox ? (
              <>
                <button
                  onClick={() => send('request_changes')}
                  disabled={!!busy}
                  className="flex items-center gap-1.5 px-4 py-2 bg-amber-500 text-white rounded-lg hover:bg-amber-600 text-sm font-medium disabled:opacity-50"
                >
                  <Pencil className="w-4 h-4" /> {busy ? 'Sending...' : 'Send change request'}
                </button>
                <button onClick={() => { setShowBox(false); setError(''); }} className="px-4 py-2 bg-gray-100 rounded-lg hover:bg-gray-200 text-sm">
                  Cancel
                </button>
              </>
            ) : (
              <button
                onClick={() => setShowBox(true)}
                className="flex items-center gap-1.5 px-4 py-2 bg-white border border-amber-400 text-amber-700 rounded-lg hover:bg-amber-50 text-sm font-medium"
              >
                <Pencil className="w-4 h-4" /> Request a change
              </button>
            )}
          </>
        ) : (
          <>
            <button
              onClick={() => send('comment')}
              disabled={!!busy || !text.trim()}
              className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 text-sm font-medium disabled:opacity-50"
            >
              {busy === 'comment' ? 'Sending...' : 'Reply'}
            </button>
            <button
              onClick={() => send('updated')}
              disabled={!!busy}
              title="Tell the client the change is made and ask them to look again"
              className="flex items-center gap-1.5 px-4 py-2 bg-white border border-blue-400 text-blue-700 rounded-lg hover:bg-blue-50 text-sm font-medium disabled:opacity-50"
            >
              <RefreshCw className="w-4 h-4" /> {busy === 'updated' ? 'Saving...' : 'Mark updated'}
            </button>
          </>
        )}
      </div>
      {isClient && event.reviewStatus === 'approved' && !showBox && (
        <p className="text-xs text-gray-500 mt-2">Thanks! You approved this post. You can still request a change before it goes out.</p>
      )}
    </div>
  );
}
