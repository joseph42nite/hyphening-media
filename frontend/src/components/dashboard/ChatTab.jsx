import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { API_BASE, authFetch } from '../../api.js';
import { messageParts, chatTime } from '../../lib/chatText.js';

export default function ChatTab({
  auth,
  clients,
  selectedChatClient,
  setSelectedChatClient,
  chatMessages,
  chatLoading,
  chatHasMore,
  onLoadOlder,
  onMessageSent,
  fetchChats,
  tasks,
  fetchTasks,
  showToast,
  formatDateStr,
  staffUsers,
  unseenCounts = {}
}) {
  const isVideoEditor = auth?.role === 'ops_video_editor';
  const chatContainerRef = useRef(null);

  // Local state for chat message input
  const [newChatMessage, setNewChatMessage] = useState('');
  const inputRef = useRef(null);

  // Reply-to state: the message the next send will quote, if any
  const [replyingTo, setReplyingTo] = useState(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState(null);
  const messageRefs = useRef({});

  // Mention system state
  const [showMentionDropdown, setShowMentionDropdown] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [mentionStartIdx, setMentionStartIdx] = useState(0);
  const [activeMentionIndex, setActiveMentionIndex] = useState(0);

  // Filter clients to only show parent/standalone companies in the sidebar
  const chatClients = React.useMemo(() => {
    return clients.filter(c => !c.parent_id);
  }, [clients]);

  // Aggregate tasks for the selected parent client and all of its children
  const clientTasks = React.useMemo(() => {
    if (!selectedChatClient) return [];
    return tasks.filter(t => {
      if (t.client_id === selectedChatClient.id) return true;
      const taskClient = clients.find(c => c.id === t.client_id);
      if (taskClient && taskClient.parent_id === selectedChatClient.id) return true;
      return false;
    });
  }, [tasks, selectedChatClient, clients]);

  // Local pagination states for Job Assignments
  const [assignmentsPage, setAssignmentsPage] = useState(1);
  const [assignmentsLimit, setAssignmentsLimit] = useState(5);

  const columns = ['todo', 'in_progress', 'review_pending', 'delivered'];

  // Follow new messages only while the reader is at the bottom; opening a chat
  // or sending a message always goes there.
  const atBottomRef = useRef(true);
  const lastMessageIdRef = useRef(null);
  const stayAtBottom = () => {
    const el = chatContainerRef.current;
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
  };
  useEffect(() => {
    atBottomRef.current = true;
  }, [selectedChatClient?.id]);
  useEffect(() => {
    const last = chatMessages.at(-1);
    const justSent = last && last.id !== lastMessageIdRef.current && last.sender_id === auth?.id;
    lastMessageIdRef.current = last?.id ?? null;
    if (justSent) atBottomRef.current = true;
    stayAtBottom();
  }, [chatMessages]);

  // Older messages go in above, so move the view down by as much as they add
  const firstMessageRef = useRef(null); // { id, top }
  useLayoutEffect(() => {
    const top = (id) => messageRefs.current[id]?.offsetTop;
    const previous = firstMessageRef.current;
    const first = chatMessages[0];
    if (previous && first?.id < previous.id && top(previous.id) !== undefined) {
      chatContainerRef.current.scrollTop += top(previous.id) - previous.top;
    }
    firstMessageRef.current = first ? { id: first.id, top: top(first.id) } : null;
  }, [chatMessages]);

  // A quoted message that had to be loaded first is jumped to once it is here
  const pendingJumpRef = useRef(null);
  useEffect(() => {
    const id = pendingJumpRef.current;
    if (id && messageRefs.current[id]) {
      pendingJumpRef.current = null;
      scrollToMessage(id, 'auto'); // no long glide past everything just loaded
    }
  }, [chatMessages]);

  const [loadingOlder, setLoadingOlder] = useState(false);
  const loadEarlier = async () => {
    setLoadingOlder(true);
    await onLoadOlder();
    setLoadingOlder(false);
  };

  const handleChatScroll = (e) => {
    const el = e.currentTarget;
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  };

  // A reply target only makes sense inside the thread it was picked from
  useEffect(() => {
    setReplyingTo(null);
    pendingJumpRef.current = null;
  }, [selectedChatClient?.id]);

  // Grow the composer with its content instead of scrolling a one-line box
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    // scrollHeight excludes the border, and the box is border-box, so add it back
    const border = el.offsetHeight - el.clientHeight;
    el.style.height = `${Math.min(el.scrollHeight + border, 140)}px`;
    stayAtBottom(); // the message list just changed height
  }, [newChatMessage, replyingTo]);

  // Click outside to close mention dropdown
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (showMentionDropdown && !event.target.closest('.mention-dropdown') && !event.target.closest('.chat-input-field')) {
        setShowMentionDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showMentionDropdown]);

  // Mention Suggestions list
  const mentionSuggestions = staffUsers.filter(u =>
    u.name.toLowerCase().includes(mentionQuery.toLowerCase())
  );

  const handleInputChange = (e) => {
    const val = e.target.value;
    setNewChatMessage(val);

    const cursorPos = e.target.selectionStart;
    const textBeforeCursor = val.slice(0, cursorPos);
    const lastAtIdx = textBeforeCursor.lastIndexOf('@');

    if (lastAtIdx !== -1) {
      const textAfterAt = textBeforeCursor.slice(lastAtIdx + 1);
      // Only trigger if there are no spaces between '@' and current cursor position
      if (!textAfterAt.includes(' ')) {
        setMentionQuery(textAfterAt);
        setMentionStartIdx(lastAtIdx);
        setShowMentionDropdown(true);
        setActiveMentionIndex(0);
        return;
      }
    }
    setShowMentionDropdown(false);
  };

  const handleInputKeyDown = (e) => {
    if (showMentionDropdown && mentionSuggestions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveMentionIndex(prev => (prev + 1) % mentionSuggestions.length);
        return;
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveMentionIndex(prev => (prev - 1 + mentionSuggestions.length) % mentionSuggestions.length);
        return;
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        selectMentionUser(mentionSuggestions[activeMentionIndex]);
        return;
      } else if (e.key === 'Escape') {
        e.preventDefault();
        setShowMentionDropdown(false);
        return;
      }
    }

    // Enter sends; Shift+Enter (or Ctrl/Cmd+Enter) drops to the next line.
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      sendChatMessage(e);
      return;
    }

    if (e.key === 'Escape' && replyingTo) {
      e.preventDefault();
      setReplyingTo(null);
    }
  };

  const startReply = (msg) => {
    setReplyingTo(msg);
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  // Jump to the message a reply quotes and flash it so it is easy to spot
  const scrollToMessage = (messageId, behavior = 'smooth') => {
    const el = messageRefs.current[messageId];
    if (!el) {
      if (!chatHasMore) return;
      pendingJumpRef.current = messageId;
      onLoadOlder(messageId).then(loaded => { if (!loaded) pendingJumpRef.current = null; });
      return;
    }
    el.scrollIntoView({ behavior, block: 'center' });
    setHighlightedMessageId(messageId);
    setTimeout(() => {
      setHighlightedMessageId(prev => (prev === messageId ? null : prev));
    }, 1600);
  };

  const selectMentionUser = (user) => {
    const textBeforeAt = newChatMessage.slice(0, mentionStartIdx);
    const textAfterCursor = newChatMessage.slice(inputRef.current?.selectionStart || newChatMessage.length);
    const newText = `${textBeforeAt}@${user.name} ${textAfterCursor}`;
    setNewChatMessage(newText);
    setShowMentionDropdown(false);

    setTimeout(() => {
      if (inputRef.current) {
        inputRef.current.focus();
        const newCursorPos = mentionStartIdx + user.name.length + 2; // +2 for @ and trailing space
        inputRef.current.setSelectionRange(newCursorPos, newCursorPos);
      }
    }, 0);
  };

  const staffNames = React.useMemo(() => staffUsers.map(u => u.name), [staffUsers]);

  // Message text with its links clickable and its mentions highlighted
  const renderMessageContent = (text) => messageParts(text, staffNames).map((part, index) => {
    if (part.type === 'link') {
      return (
        <a key={index} className="chat-message-link" href={part.href} target="_blank" rel="noopener noreferrer">
          {part.text}
        </a>
      );
    }
    if (part.type === 'mention') {
      return (
        <span
          key={index}
          style={{
            background: '#fef3c7',
            color: '#d97706',
            padding: '2px 6px',
            borderRadius: '4px',
            fontWeight: 'bold',
            border: '1px solid #f59e0b',
            fontSize: '0.85rem'
          }}
        >
          {part.text}
        </span>
      );
    }
    return part.text;
  });

  const sendingRef = useRef(false);
  const sendChatMessage = async (e) => {
    e.preventDefault();
    if (!newChatMessage.trim() || !selectedChatClient || sendingRef.current) return;
    sendingRef.current = true;

    // A reply is filed against the client the quoted message belongs to, so it
    // stays with its parent even when the thread mixes brands of one family.
    const targetClientId = replyingTo?.client_id || selectedChatClient.id;

    try {
      const res = await authFetch(`/api/clients/${targetClientId}/chats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: newChatMessage, reply_to_id: replyingTo?.id || null })
      });
      const data = await res.json();
      if (res.ok) {
        setNewChatMessage('');
        setReplyingTo(null);
        setShowMentionDropdown(false);
        onMessageSent(data.message);
      } else {
        showToast(data.error || 'Failed to send message', 'error');
      }
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      sendingRef.current = false;
    }
  };

  const updateTaskStatus = async (taskId, newStatus) => {
    try {
      const res = await fetch(`${API_BASE}/api/tasks/${taskId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus }),
        credentials: 'include'
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error);
      }
      showToast('Status updated successfully', 'success');
      fetchTasks();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const getTaskPriority = (task) => {
    if (task.task_type === 'social') {
      if (task.due_date) {
        const todayStr = new Date().toLocaleDateString('en-CA');
        if (task.due_date < todayStr) return 'high';
        if (task.due_date === todayStr) return 'medium';
        if (task.due_date > todayStr) return 'low';
      }
      return 'medium';
    }
    return task.priority || 'medium';
  };

  const getPriorityBadgeClass = (priority) => {
    if (priority === 'urgent' || priority === 'high') return 'danger';
    if (priority === 'medium') return 'warning';
    if (priority === 'low') return 'muted';
    return 'muted';
  };

  const isOverdue = (task) => {
    if (!task.due_date || task.status === 'delivered') return false;
    const todayStr = new Date().toLocaleDateString('en-CA');
    return task.due_date < todayStr;
  };

  // Kept between renders, so typing doesn't redraw every message
  const messageList = React.useMemo(() => chatMessages.map(msg => {
    const isMe = msg.sender_id === auth?.id;
    const messageClient = clients.find(cl => cl.id === msg.client_id);
    const showBrandName = messageClient && messageClient.id !== selectedChatClient.id;
    const isHighlighted = highlightedMessageId === msg.id;
    return (
      <div
        key={msg.id}
        ref={el => { messageRefs.current[msg.id] = el; }}
        className={`chat-message-bubble ${isMe ? 'chat-message-me' : 'chat-message-other'}`}
        style={isHighlighted ? { outline: '3px solid var(--warning)', outlineOffset: '2px' } : undefined}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '2px' }}>
          <div style={{ fontSize: '0.7rem', fontWeight: 'bold', color: isMe ? '#a1a1aa' : 'var(--text-muted)' }}>
            {msg.sender_name} {showBrandName && `(${messageClient.name})`} • {chatTime(msg.created_at)}
          </div>
          <button
            type="button"
            className="chat-reply-btn"
            onClick={() => startReply(msg)}
            title="Reply to this message"
            style={{
              marginLeft: 'auto',
              background: 'transparent',
              border: 'none',
              padding: '0 2px',
              cursor: 'pointer',
              fontSize: '0.7rem',
              fontWeight: 'bold',
              textTransform: 'uppercase',
              color: isMe ? '#a1a1aa' : 'var(--text-muted)'
            }}
          >
            ↩ Reply
          </button>
        </div>

        {msg.reply_to_id && (
          <div
            onClick={() => scrollToMessage(msg.reply_to_id)}
            title="Go to the quoted message"
            style={{
              borderLeft: `3px solid ${isMe ? '#a1a1aa' : '#000'}`,
              background: isMe ? 'rgba(255,255,255,0.12)' : '#f4f4f5',
              borderRadius: '4px',
              padding: '4px 8px',
              marginBottom: '6px',
              cursor: 'pointer',
              opacity: 0.9
            }}
          >
            <div style={{ fontSize: '0.68rem', fontWeight: 'bold' }}>
              {msg.reply_to_sender_name || 'Deleted message'}
            </div>
            <div style={{
              fontSize: '0.75rem',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden'
            }}>
              {msg.reply_to_message || 'This message is no longer available'}
            </div>
          </div>
        )}

        <div style={{ fontWeight: '500', fontSize: '0.9rem', whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: '1.4' }}>
          {renderMessageContent(msg.message)}
        </div>
      </div>
    );
  }), [chatMessages, chatHasMore, clients, selectedChatClient, highlightedMessageId, staffNames, auth]);

  return (
    <div className="workspace-layout">
      {/* Left Bento: Client selector */}
      <div className="glass" style={{ display: 'flex', flexDirection: 'column', gap: '12px', height: 'fit-content' }}>
        <h3 style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '8px', marginBottom: '8px' }}>Clients</h3>
        <div className="workspace-client-list" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {chatClients.map(c => (
            <div
              key={c.id}
              onClick={() => {
                setSelectedChatClient(c);
                fetchChats(c.id);
              }}
              style={{
                padding: '12px 16px',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--border-color)',
                cursor: 'pointer',
                background: selectedChatClient?.id === c.id ? 'var(--accent)' : 'rgba(255, 255, 255, 0.04)',
                color: selectedChatClient?.id === c.id ? '#fff' : 'var(--text-primary)',
                boxShadow: selectedChatClient?.id === c.id ? '0 4px 18px rgba(224, 35, 28, 0.4)' : 'none',
                fontWeight: 'bold',
                transition: 'all 0.15s ease',
                position: 'relative',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px'
              }}
            >
              <span>{c.parent_name ? `${c.parent_name} - ${c.name}` : c.name}</span>
              {(() => {
                let totalUnseen = unseenCounts[c.id] || 0;
                clients.forEach(child => {
                  if (child.parent_id === c.id) {
                    totalUnseen += unseenCounts[child.id] || 0;
                  }
                });
                if (totalUnseen > 0) {
                  return (
                    <span style={{
                      position: 'absolute',
                      top: '-10px',
                      right: '-10px',
                      background: 'var(--accent)',
                      color: '#fff',
                      border: '1px solid rgba(255, 255, 255, 0.3)',
                      borderRadius: '50%',
                      minWidth: '22px',
                      height: '22px',
                      padding: '2px',
                      fontSize: '0.75rem',
                      fontWeight: 'bold',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      boxShadow: '0 2px 8px rgba(224, 35, 28, 0.5)',
                      zIndex: 10
                    }}>
                      {totalUnseen}
                    </span>
                  );
                }
                return null;
              })()}
            </div>
          ))}
        </div>
      </div>

      {/* Right Workspaces */}
      {selectedChatClient ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {/* Right Top Bento: Chat */}
          <div className="glass workspace-chat-box" style={{ display: 'flex', flexDirection: 'column' }}>
            <h3 style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '8px', marginBottom: '12px' }}>
              Internal Chat — {selectedChatClient.name}
            </h3>

            {/* Messages container */}
            <div ref={chatContainerRef} onScroll={handleChatScroll} style={{ flexGrow: 1, overflowY: 'auto', overflowAnchor: 'none', display: 'flex', flexDirection: 'column', gap: '10px', padding: '14px', background: 'rgba(5, 7, 10, 0.65)', borderRadius: '12px', border: '1px solid var(--border-color)', marginBottom: '12px' }}>
              {chatMessages.length === 0 ? (
                <div style={{ color: 'var(--text-muted)', textAlign: 'center', marginTop: '100px' }}>
                  {chatLoading ? 'Loading messages…' : 'No internal chat messages yet. Start the conversation!'}
                </div>
              ) : (
                <>
                  {chatHasMore && (
                    <button type="button" className="btn" disabled={loadingOlder} onClick={loadEarlier} style={{ alignSelf: 'center', flexShrink: 0, padding: '6px 14px', fontSize: '0.75rem' }}>
                      {loadingOlder ? 'Loading…' : 'Load earlier messages'}
                    </button>
                  )}
                  {messageList}
                </>
              )}
            </div>

            {/* Message Input form */}
            <div style={{ position: 'relative' }}>
              {showMentionDropdown && mentionSuggestions.length > 0 && (
                <div
                  className="mention-dropdown"
                  style={{
                    position: 'absolute',
                    bottom: 'calc(100% + 8px)',
                    left: '0',
                    width: '280px',
                    maxHeight: '200px',
                    overflowY: 'auto',
                    background: 'rgba(12, 16, 22, 0.98)',
                    border: '1px solid var(--border-color)',
                    boxShadow: 'var(--shadow-lg)',
                    borderRadius: '8px',
                    zIndex: 1000,
                    display: 'flex',
                    flexDirection: 'column',
                    padding: '4px 0',
                    backdropFilter: 'blur(20px)'
                  }}
                >
                  <div style={{ padding: '6px 12px', fontSize: '0.75rem', fontWeight: 'bold', textTransform: 'uppercase', color: 'var(--text-muted)', borderBottom: '1px solid var(--border-color)', marginBottom: '4px' }}>
                    Mention Team Member
                  </div>
                  {mentionSuggestions.map((user, idx) => {
                    const isActive = idx === activeMentionIndex;
                    return (
                      <div
                        key={user.id}
                        onClick={() => selectMentionUser(user)}
                        onMouseEnter={() => setActiveMentionIndex(idx)}
                        style={{
                          padding: '8px 12px',
                          cursor: 'pointer',
                          background: isActive ? 'var(--accent)' : 'transparent',
                          color: isActive ? '#fff' : 'var(--text-primary)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '2px',
                          transition: 'background 0.1s ease, color 0.1s ease'
                        }}
                      >
                        <div style={{ fontWeight: 'bold', fontSize: '0.85rem' }}>{user.name}</div>
                        <div style={{ fontSize: '0.7rem', opacity: isActive ? 0.8 : 0.6 }}>
                          {user.role.replace('ops_', '').replace('_', ' ')}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              {replyingTo && (
                <div style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '10px',
                  padding: '8px 10px',
                  marginBottom: '8px',
                  background: 'rgba(255, 255, 255, 0.04)',
                  border: '1px solid var(--border-color)',
                  borderRadius: '8px'
                }}>
                  <div style={{ borderLeft: '3px solid var(--accent)', paddingLeft: '8px', flexGrow: 1, minWidth: 0 }}>
                    <div style={{ fontSize: '0.7rem', fontWeight: 'bold', textTransform: 'uppercase', color: 'var(--text-muted)' }}>
                      Replying to {replyingTo.sender_name}
                    </div>
                    <div style={{
                      fontSize: '0.8rem',
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden'
                    }}>
                      {replyingTo.message}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReplyingTo(null)}
                    title="Cancel reply"
                    style={{ background: 'transparent', border: 'none', cursor: 'pointer', fontWeight: 'bold', fontSize: '1rem', lineHeight: 1 }}
                  >
                    ✕
                  </button>
                </div>
              )}
              <form onSubmit={sendChatMessage} style={{ display: 'flex', gap: '12px', alignItems: 'flex-end' }}>
                <textarea
                  ref={inputRef}
                  rows={1}
                  className="form-control chat-input-field"
                  placeholder="Type internal chat message...  (Enter to send, Shift+Enter for a new line)"
                  value={newChatMessage}
                  onChange={handleInputChange}
                  onKeyDown={handleInputKeyDown}
                  style={{ flexGrow: 1, resize: 'none', overflowY: 'auto', maxHeight: '140px', lineHeight: '1.4', fontFamily: 'inherit' }}
                  required
                />
                <button type="submit" className="btn btn-primary">
                  Send
                </button>
              </form>
            </div>
          </div>


          {/* Right Bottom Bento: Assignments */}
          <div className="glass">
            <h3 style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '8px', marginBottom: '12px' }}>
              Job Assignments — {selectedChatClient.name}
            </h3>

            <div className="table-container">
              <table>
                <thead>
                  <tr>
                    <th>Task / Job</th>
                    <th>Type</th>
                    <th>Priority</th>
                    <th>Due Date</th>
                    {!isVideoEditor && <th>Assignee</th>}
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    if (clientTasks.length === 0) {
                      return (
                        <tr>
                          <td colSpan={isVideoEditor ? 5 : 6} style={{ textAlign: 'center', padding: '24px', color: 'var(--text-muted)' }}>
                            {isVideoEditor ? 'No video tasks assigned to you for this client.' : 'No tasks assigned to this client.'}
                          </td>
                        </tr>
                      );
                    }
                    const startIndex = (assignmentsPage - 1) * assignmentsLimit;
                    const paginatedTasks = clientTasks.slice(startIndex, startIndex + assignmentsLimit);

                    return paginatedTasks.map(task => (
                      <tr key={task.id}>
                        <td style={{ fontWeight: 'bold' }}>
                          {task.title}
                          {task.client_id !== selectedChatClient.id && (
                            <div style={{ fontSize: '0.75rem', color: 'var(--accent)', fontWeight: 'normal', marginTop: '2px' }}>
                              Brand: <span style={{ fontWeight: 'bold' }}>{task.client_name}</span>
                            </div>
                          )}
                        </td>
                        <td>
                          <span className="badge badge-muted" style={{ fontSize: '0.7rem' }}>{task.task_type}</span>
                        </td>
                        <td>
                          <span className={`badge badge-${getPriorityBadgeClass(getTaskPriority(task))}`}>
                            {getTaskPriority(task)}
                          </span>
                        </td>
                        <td style={{ color: isOverdue(task) ? 'var(--danger)' : 'inherit', fontWeight: isOverdue(task) ? 'bold' : 'normal' }}>
                          {task.due_date ? formatDateStr(task.due_date) : 'No due date'} {isOverdue(task) && '⚠️'}
                        </td>
                        {!isVideoEditor && (
                          <td>
                            <select
                              className="form-control"
                              value={task.assigned_to || ''}
                              onChange={async (e) => {
                                const val = e.target.value ? parseInt(e.target.value) : null;
                                try {
                                  const res = await fetch(`${API_BASE}/api/tasks/${task.id}`, {
                                    method: 'PATCH',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({ assigned_to: val }),
                                    credentials: 'include'
                                  });
                                  if (res.ok) {
                                    showToast('Task assigned successfully', 'success');
                                    fetchTasks();
                                  } else {
                                    const data = await res.json();
                                    throw new Error(data.error);
                                  }
                                } catch (err) {
                                  showToast(err.message, 'error');
                                }
                              }}
                              style={{ padding: '6px', fontSize: '0.8rem' }}
                            >
                              <option value="">Unassigned</option>
                              {staffUsers.map(u => (
                                <option key={u.id} value={u.id}>{u.name} ({u.role.replace('ops_', '').replace('_', ' ')})</option>
                              ))}
                            </select>
                          </td>
                        )}
                        <td>
                          <select
                            className="form-control task-card-status-select"
                            value={task.status}
                            onChange={(e) => updateTaskStatus(task.id, e.target.value)}
                          >
                            {columns.map(status => (
                              <option key={status} value={status}>
                                {status === 'todo' ? 'To-Do Today' : status === 'in_progress' ? 'In Progress' : status === 'done' ? 'Done' : status === 'backlog' ? 'Backlog' : status.replace('_', ' ')}
                              </option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    ));
                  })()}
                </tbody>
              </table>
            </div>

            {/* Pagination Controls */}
            {(() => {
              if (clientTasks.length === 0) return null;
              return (
                <div style={{ marginTop: '16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px', borderTop: '1px solid var(--border-color)', paddingTop: '16px' }}>
                  <div style={{ fontWeight: '800', fontSize: '0.9rem', textTransform: 'uppercase', fontFamily: 'var(--font-heading)' }}>
                    Showing <span style={{ fontFamily: 'var(--font-mono)' }}>{Math.min((assignmentsPage - 1) * assignmentsLimit + 1, clientTasks.length)}</span> to{' '}
                    <span style={{ fontFamily: 'var(--font-mono)' }}>{Math.min(assignmentsPage * assignmentsLimit, clientTasks.length)}</span> of{' '}
                    <span style={{ fontFamily: 'var(--font-mono)' }}>{clientTasks.length}</span> entries
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: '0.8rem', fontWeight: '800', textTransform: 'uppercase', color: 'var(--text-muted)' }}>Show</span>
                      <select
                        className="form-control"
                        value={assignmentsLimit}
                        onChange={(e) => {
                          setAssignmentsLimit(parseInt(e.target.value));
                          setAssignmentsPage(1);
                        }}
                        style={{ width: 'auto', padding: '8px 16px 8px 12px', height: 'auto', fontSize: '0.85rem', borderWidth: '2px', cursor: 'pointer' }}
                      >
                        <option value={5}>5</option>
                        <option value={10}>10</option>
                        <option value={25}>25</option>
                        <option value={50}>50</option>
                      </select>
                      <span style={{ fontSize: '0.8rem', fontWeight: '800', textTransform: 'uppercase', color: 'var(--text-muted)' }}>entries</span>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <button className="btn" style={{ padding: '8px 14px', fontSize: '0.75rem', borderWidth: '2px', boxShadow: '2px 2px 0px #000' }} disabled={assignmentsPage === 1} onClick={() => setAssignmentsPage(1)}>First</button>
                      <button className="btn" style={{ padding: '8px 14px', fontSize: '0.75rem', borderWidth: '2px', boxShadow: '2px 2px 0px #000' }} disabled={assignmentsPage === 1} onClick={() => setAssignmentsPage(assignmentsPage - 1)}>Prev</button>

                      {(() => {
                        const totalPages = Math.ceil(clientTasks.length / assignmentsLimit);
                        const buttons = [];
                        const startPage = Math.max(1, assignmentsPage - 2);
                        const endPage = Math.min(totalPages, assignmentsPage + 2);
                        for (let i = startPage; i <= endPage; i++) {
                          buttons.push(
                            <button key={i} className={`btn ${assignmentsPage === i ? 'btn-primary' : ''}`} style={{ padding: '8px 12px', fontSize: '0.75rem', borderWidth: '2px', boxShadow: assignmentsPage === i ? 'none' : '2px 2px 0px #000', minWidth: '32px' }} onClick={() => setAssignmentsPage(i)}>
                              {i}
                            </button>
                          );
                        }
                        return buttons;
                      })()}

                      <button className="btn" style={{ padding: '8px 14px', fontSize: '0.75rem', borderWidth: '2px', boxShadow: '2px 2px 0px #000' }} disabled={assignmentsPage >= Math.ceil(clientTasks.length / assignmentsLimit)} onClick={() => setAssignmentsPage(assignmentsPage + 1)}>Next</button>
                      <button className="btn" style={{ padding: '8px 14px', fontSize: '0.75rem', borderWidth: '2px', boxShadow: '2px 2px 0px #000' }} disabled={assignmentsPage >= Math.ceil(clientTasks.length / assignmentsLimit)} onClick={() => setAssignmentsPage(Math.ceil(clientTasks.length / assignmentsLimit))}>Last</button>
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      ) : (
        <div className="glass" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '400px', color: 'var(--text-muted)' }}>
          Select a client to view assignments and internal chats.
        </div>
      )}
    </div>
  );
}
