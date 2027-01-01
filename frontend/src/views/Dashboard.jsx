import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { API_BASE, authFetch, openEventStream } from '../api.js';
import {
  Folder, Calendar, Shield, FileSpreadsheet,
  MessageSquare, FileText, Bell, BellOff, Cpu, Megaphone, UserPlus, Award, ClipboardCheck,
  ClipboardList, Send, Landmark, Sun, PenLine, Wrench, Lightbulb, Clapperboard } from 'lucide-react';
import OpsShell, { roleLabelOf } from '../components/ops/OpsShell.jsx';
import TodayPage, { useToday } from '../components/ops/TodayPage.jsx';

import LeadsTab from '../components/dashboard/LeadsTab.jsx';
import TasksTab from '../components/dashboard/TasksTab.jsx';
import ScriptTrackerTab from '../components/dashboard/ScriptTrackerTab.jsx';
import MarketingDataTab from '../components/dashboard/MarketingDataTab.jsx';
import AuditLogsTab from '../components/dashboard/AuditLogsTab.jsx';
import ChatTab from '../components/dashboard/ChatTab.jsx';
import { mergeMessages, applyNewestPage, applyOlderPage } from '../lib/chatText.js';
import ContentModal from '../components/dashboard/ContentModal.jsx';
import BlogTab from '../components/dashboard/BlogTab.jsx';
import BlogMonitorTab from '../components/dashboard/BlogMonitorTab.jsx';
import VideoMonitorTab from '../components/dashboard/VideoMonitorTab.jsx';
import CaseStudiesTab from '../components/dashboard/CaseStudiesTab.jsx';
import ClientsTab from '../components/dashboard/ClientsTab.jsx';
import SeoMonitorTab from '../components/dashboard/SeoMonitorTab.jsx';
import AdsMonitorTab from '../components/dashboard/AdsMonitorTab.jsx';
import OutboundTab from '../components/dashboard/OutboundTab.jsx';
import SiteChangesTab from '../components/dashboard/SiteChangesTab.jsx';
import GapsTab from '../components/dashboard/GapsTab.jsx';
import ManualTasksTab from '../components/dashboard/ManualTasksTab.jsx';
import AccountsTab from '../components/dashboard/accounts/AccountsTab.jsx';
import { CONTENT_FORM_DEFAULTS, buildContentPayload, buildContentFormState } from '../components/dashboard/contentFormHelper.js';


/** Tabs the server keeps a count for — mirrors BADGED_TABS in tabNotifications.js. */
const BADGED_TABS = ['seo', 'ads', 'scripts', 'tasks', 'blog'];

/**
 * Count badge on a nav tab.
 *
 * One component for every tab so they cannot drift apart visually — the Client
 * Workspace badge already looked like this, and each new one was going to be
 * another copy of the same twenty lines of positioning.
 *
 * Renders nothing at zero: a badge showing 0 is a permanent decoration, and the
 * point is that it appears only when there is something to do.
 */
function TabBadge({ count }) {
  if (!count) return null;
  return (
    <span style={{
      position: 'absolute',
      top: '-6px',
      right: '-4px',
      background: 'var(--accent)',
      color: '#ffffff',
      border: '1px solid rgba(255, 255, 255, 0.3)',
      borderRadius: '9999px',
      minWidth: '18px',
      height: '18px',
      padding: '0 5px',
      fontSize: '0.65rem',
      fontWeight: '800',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      boxShadow: '0 2px 8px rgba(224, 35, 28, 0.5)',
      zIndex: 20,
      pointerEvents: 'none',
      whiteSpace: 'nowrap'
    }}>
      {count > 99 ? '99+' : count}
    </span>
  );
}

const CHAT_PAGE = 50; // messages loaded at a time

export default function Dashboard({ auth, setAuth, showToast }) {
  const navigate = useNavigate();
  
  const formatDateStr = (dateStr) => {
    if (!dateStr) return '-';
    const parts = dateStr.split('-');
    if (parts.length !== 3) return dateStr;
    const [year, month, day] = parts;
    const monthName = [
      'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
      'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
    ][parseInt(month) - 1];
    return `${parseInt(day)} ${monthName} ${year}`;
  };

  const userRole = auth?.role || 'ops_video_editor';
  const isAdmin = ['admin', 'super_admin'].includes(userRole);
  const isSMM = userRole === 'ops_social_media_manager';
  const isVideoEditor = userRole === 'ops_video_editor';
  // Manual tasks and Outreach: everyone but the video editor login (OUTREACH_ROLES on the server).
  const isStaff = isAdmin || isSMM || isVideoEditor;
  const canManual = isAdmin || isSMM || userRole === 'cinematographer';
  
  // Tab states. The open page is kept in the URL (?page=seo) so a reload stays
  // on it; Today is the first page after sign-in.
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState(() => searchParams.get('page') || 'today');
  const [leadRemindersCount, setLeadRemindersCount] = useState(0);
  const [leadRemindersDismissed, setLeadRemindersDismissed] = useState(false);
  
  // Data states
  const [tasks, setTasks] = useState([]);
  const [clients, setClients] = useState([]);
  // Past clients (is_active = 0) show only in the Clients tab; every other tab works on these.
  const activeClients = React.useMemo(() => clients.filter(c => c.is_active !== 0), [clients]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [auditPage, setAuditPage] = useState(1);
  const [auditLimit, setAuditLimit] = useState(25);
  const [totalAuditLogs, setTotalAuditLogs] = useState(0);

  // Selected client for marketing reports
  const [selectedClientForReports, setSelectedClientForReports] = useState(null);
  const [marketingContent, setMarketingContent] = useState([]);
  const [adCampaigns, setAdCampaigns] = useState([]);
  const [availableAdMonths, setAvailableAdMonths] = useState([]);
  const [selectedAdMonth, setSelectedAdMonth] = useState('');
  const [adLeadTotals, setAdLeadTotals] = useState(null);
  const [monthlyReports, setMonthlyReports] = useState([]);
  const [marketingScripts, setMarketingScripts] = useState([]);
  const [staffUsers, setStaffUsers] = useState([]);

  // Chat state
  const [selectedChatClient, setSelectedChatClient] = useState(null);
  const [chat, setChat] = useState({ messages: [], hasMore: false });
  const chatMessages = chat.messages;
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const loadingOlderRef = useRef(false);
  const [chatLoading, setChatLoading] = useState(false);
  const chatRequestRef = useRef({ clientId: null, number: 0 });
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [notificationPermission, setNotificationPermission] = useState(typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'default');
  const [unseenCounts, setUnseenCounts] = useState({}); // unread messages by parent client id
  const unreadRequestRef = useRef(0);
  const [clientRecencyOrder, setClientRecencyOrder] = useState([]);

  // Per-tab badge counts from /api/notifications/tabs. Replaces the daily
  // Telegram digests: visible only while the work exists, and gone once it is
  // done, rather than pushed every morning regardless.
  const [tabCounts, setTabCounts] = useState({});

  const fetchLeadReminders = async () => {
    if (!isAdmin && !isSMM) return; // the video editor has no Leads page
    try {
      const res = await authFetch('/api/leads/reminders');
      if (!res.ok) return;
      const data = await res.json();
      const todayStr = new Date().toLocaleDateString('en-CA');
      const isAfter12PM = new Date().getHours() >= 12;
      const activeReminders = (data.leads || []).filter(l => {
        if (!l.follow_up_date) return false;
        if (l.follow_up_date < todayStr) return true;
        if (l.follow_up_date === todayStr) return isAfter12PM;
        return false;
      });
      setLeadRemindersCount(activeReminders.length);
    } catch {
      // Affordance
    }
  };

  const fetchTabCounts = async () => {
    try {
      const res = await authFetch('/api/notifications/tabs');
      if (!res.ok) return;
      const data = await res.json();
      setTabCounts(data.tabs || {});
    } catch {
      // Badges are an affordance; a failed fetch just leaves them as they were.
    }
  };

  /** The chat on screen right now, or null. */
  const viewedChatId = () => (!document.hidden && activeTabRef.current === 'client-workspaces' && selectedChatClientRef.current?.id) || null;

  /**
   * Unread chat counts from the server; with readUpTo, first mark the chat on
   * screen as read up to that message. Only the newest answer counts.
   */
  const syncUnread = async (readUpTo) => {
    if (!isStaff) return;
    const number = ++unreadRequestRef.current;
    try {
      const res = await (readUpTo
        ? authFetch(`/api/clients/${viewedChatId()}/chats/read`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ last_id: readUpTo }),
        })
        : authFetch('/api/clients/chats/unread'));
      if (!res.ok) return;
      const { unread } = await res.json();
      if (number === unreadRequestRef.current) setUnseenCounts({ ...unread, [viewedChatId()]: 0 });
    } catch {
      // As with the tab badges: the next poll corrects them.
    }
  };

  /**
   * Opening a tab dismisses its badge for good — the server records the moment,
   * and the count restarts at 1 the next time something new shows up (a client
   * replies to a script, an audit ages out, a task goes overdue). This used to
   * be a `viewedTabs` object in React state, which lost the dismissal on every
   * reload and, worse, hid the badge for the rest of the session so genuinely
   * new work never showed at all.
   *
   * The response carries the recomputed counts, so the badge clears in one
   * round trip instead of waiting for the next poll.
   */
  const markTabSeen = async (tabName) => {
    if (!BADGED_TABS.includes(tabName)) return;
    setTabCounts(prev => ({ ...prev, [tabName]: 0 }));
    try {
      const res = await authFetch(`/api/notifications/tabs/${tabName}/seen`, {
        method: 'POST'
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data.tabs) setTabCounts(data.tabs);
    } catch {
      // The optimistic clear above stands until the next poll corrects it.
    }
  };

  // Where Today sent us: { client_id, item, ... } from src/services/today.js. Any
  // other way of opening a page clears it.
  const [focus, setFocus] = useState(null);

  const handleTabClick = (tabName) => {
    setFocus(null);
    setActiveTab(tabName);
    if (tabName === 'leads') {
      setLeadRemindersDismissed(true);
    }
    if (tabName === 'scripts') {
      if (selectedScriptClient) fetchMarketingData(selectedScriptClient.id);
      const pendingScript = (marketingScripts || []).find(s => s.has_unseen_changes === 1 || s.content_status === 'Pending Client Approval');
      if (pendingScript && pendingScript.month) {
        setScriptMonth(pendingScript.month);
      }
    }
  };

  /** Open a page on the client and item a Today card or row points at. */
  const openFromToday = (pageId, go) => {
    const id = go?.client_id;
    handleTabClick(pageId);
    // These pages read their client from storage when they open. Site changes,
    // Leads, Accounts and Blog Monitor get it through `focus`.
    const stored = { seo: 'seo_monitor_selected_client_id', manual: 'seo_monitor_selected_client_id', ads: 'ads_monitor_selected_client_id', outbound: 'outbound_client' }[pageId];
    if (id && stored) { try { localStorage.setItem(stored, String(id)); } catch { /* storage off */ } }
    if (pageId === 'accounts' && go?.section) sessionStorage.setItem('accounts_section', go.section);
    if (pageId === 'calendar') setCalendarClientFilter(id ? String(id) : '');
    if (pageId === 'scripts' && id) {
      const client = clients.find(c => c.id === id);
      if (client) { setSelectedScriptClient(client); fetchMarketingData(id); }
      if (go.month) setScriptMonth(go.month);
    }
    setFocus(go || null);
  };

  // Scroll to the item Today pointed at and outline it for a moment. The page
  // loads its own rows, so keep looking for a few seconds.
  useEffect(() => {
    if (!focus?.item) return undefined;
    const started = Date.now();
    let off;
    const t = setInterval(() => {
      const el = document.querySelector(`[data-focus="${CSS.escape(focus.item)}"]`);
      if (!el && Date.now() - started < 8000) return;
      clearInterval(t);
      if (!el) return;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.add('today-focus');
      off = setTimeout(() => el.classList.remove('today-focus'), 4000);
    }, 200);
    return () => { clearInterval(t); clearTimeout(off); };
  }, [focus]);

  // Nothing to badge on the tab you are already looking at.
  const getTabBadgeCount = (tabName, count) => (activeTab === tabName ? 0 : count || 0);

  // SSE State
  const [sseConnected, setSseConnected] = useState(false);


  // Calendar states
  const [calendarClientFilter, setCalendarClientFilter] = useState('');
  const [calendarMarketingContent, setCalendarMarketingContent] = useState([]);

  // Modals state
  const [showContentModal, setShowContentModal] = useState(false);
  const [editingContent, setEditingContent] = useState(null);
  const [contentFormData, setContentFormData] = useState({ ...CONTENT_FORM_DEFAULTS });

  // Script Tracker states
  const [selectedScriptClient, setSelectedScriptClient] = useState(null);
  const [scriptMonth, setScriptMonth] = useState(new Date().toISOString().substring(0, 7));

  // Refs to avoid closing EventSource connection when selected client / client list changes
  const selectedClientForReportsRef = useRef(selectedClientForReports);
  selectedClientForReportsRef.current = selectedClientForReports;

  const selectedScriptClientRef = useRef(selectedScriptClient);
  selectedScriptClientRef.current = selectedScriptClient;

  const selectedChatClientRef = useRef(selectedChatClient);
  selectedChatClientRef.current = selectedChatClient;

  const activeTabRef = useRef(activeTab);
  const navIdsRef = useRef([]);
  const prevTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  const clientsRef = useRef(clients);
  clientsRef.current = clients;

  const chatContainerRef = useRef(null);

  // Auto-scroll only the chat messages container (not the page)
  // Badge counts: whenever the tab changes and on a slow timer for anything
  // that changes server-side. Opening a badged tab marks it seen first — that
  // call returns the fresh counts, so the plain fetch is only for the others.
  useEffect(() => {
    fetchLeadReminders();
    if (BADGED_TABS.includes(activeTab)) {
      markTabSeen(activeTab);
    } else {
      fetchTabCounts();
    }
    syncUnread();
    const t = setInterval(() => {
      fetchTabCounts();
      syncUnread();
      fetchLeadReminders();
    }, 120000);
    return () => { clearInterval(t); };
  }, [activeTab]);

  // Keep ?page= in step with the open page, and send a page this role can't
  // open (an old link, a hand-typed URL) back to Today.
  useEffect(() => {
    if (!navIdsRef.current.includes(activeTab)) {
      setActiveTab('today');
      return;
    }
    // Coming back to Today shows fresh numbers (the first load is useToday's own).
    if (activeTab === 'today' && prevTabRef.current !== 'today') today.reload();
    prevTabRef.current = activeTab;
    if (searchParams.get('page') !== activeTab) {
      const next = new URLSearchParams(searchParams);
      next.set('page', activeTab);
      setSearchParams(next, { replace: true });
    }
  }, [activeTab]);

  useEffect(() => {
    if (chatContainerRef.current) {
      const container = chatContainerRef.current;
      container.scrollTop = container.scrollHeight;
      const timer = setTimeout(() => {
        container.scrollTop = container.scrollHeight;
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [chatMessages, activeTab, selectedChatClient]);

  // A chat is read once its messages are on screen: page open, browser tab in front.
  const [pageVisible, setPageVisible] = useState(!document.hidden);
  useEffect(() => {
    const update = () => setPageVisible(!document.hidden);
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  const lastChatId = chatMessages.at(-1)?.id;
  useEffect(() => {
    if (lastChatId && viewedChatId()) syncUnread(lastChatId);
  }, [lastChatId, selectedChatClient?.id, activeTab, pageVisible]);

  // Request Notification Permissions on load
  useEffect(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      if (Notification.permission === 'default') {
        Notification.requestPermission();
      }
    }
  }, []);

  // Helper to play synthesized notification chime
  const playNotificationSound = (force = false, isMention = false) => {
    if (!soundEnabled && !force) return;
    try {
      const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const playTone = (freq, startTime, duration) => {
        const osc = audioCtx.createOscillator();
        const gainNode = audioCtx.createGain();
        
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, startTime);
        
        gainNode.gain.setValueAtTime(0, startTime);
        gainNode.gain.linearRampToValueAtTime(0.15, startTime + 0.02); // quick smooth fade-in
        gainNode.gain.exponentialRampToValueAtTime(0.0001, startTime + duration); // smooth decay
        
        osc.connect(gainNode);
        gainNode.connect(audioCtx.destination);
        
        osc.start(startTime);
        osc.stop(startTime + duration);
      };

      const now = audioCtx.currentTime;
      if (isMention) {
        // Special mention chime: rising triad chord G5 (783.99 Hz), C6 (1046.50 Hz), E6 (1318.51 Hz)
        playTone(783.99, now, 0.15);
        playTone(1046.50, now + 0.1, 0.15);
        playTone(1318.51, now + 0.2, 0.4);
      } else {
        // Soft, premium chime: G5 (783.99 Hz) then C6 (1046.50 Hz)
        playTone(783.99, now, 0.35);
        playTone(1046.50, now + 0.08, 0.45);
      }
    } catch (err) {
      console.warn('AudioContext playback failed. Requires user interaction first.', err);
    }
  };

  // Helper to trigger system Notification
  const triggerSystemNotification = (title, body) => {
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification(title, { body });
      } catch (err) {
        console.error('Failed to trigger system notification:', err);
      }
    }
  };

  // Helper to handle manual notification permission request
  const handleRequestPermission = () => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      Notification.requestPermission().then(permission => {
        setNotificationPermission(permission);
        if (permission === 'granted') {
          showToast('System notifications enabled!', 'success');
          playNotificationSound(true);
        } else if (permission === 'denied') {
          showToast('System notifications blocked. Please enable them in browser settings.', 'warning');
        }
      });
    }
  };

  // Helper to toggle sound chime mute/unmute
  const toggleSound = () => {
    setSoundEnabled(prev => {
      const newVal = !prev;
      showToast(newVal ? 'Chime sound enabled' : 'Chime sound muted', 'info');
      if (newVal) {
        playNotificationSound(true);
      }
      return newVal;
    });
  };

  // 1. Initial Data Fetch Hook
  useEffect(() => {
    if (!auth) {
      navigate('/login');
      return;
    }
    
    fetchTasks();
    fetchStaffUsers();
    fetchClients();
  }, [auth]);

  // 1b. Audit Logs Fetch Hook
  useEffect(() => {
    if (auth && isAdmin && activeTab === 'audit') {
      fetchAuditLogs(auditPage, auditLimit);
    }
  }, [auth, isAdmin, activeTab, auditPage, auditLimit]);

  // 2. SSE Connection Hook
  useEffect(() => {
    if (!auth) return;

    const stream = openEventStream('/api/events', {
      task_updated: (e) => {
        const data = JSON.parse(e.data);
        showToast(`Task "${data.title}" updated to ${data.status}`, 'info');
        fetchTasks();
      },

      content_approved: () => {
        showToast(`Content approved by client!`, 'success');
        if (selectedClientForReportsRef.current) {
          fetchMarketingData(selectedClientForReportsRef.current.id);
        }
        fetchCalendarMarketingContent();
      },

      script_updated: () => {
        if (selectedScriptClientRef.current) {
          fetchMarketingData(selectedScriptClientRef.current.id);
        }
        fetchTabCounts();
      },

      client_feedback: (e) => {
        const data = JSON.parse(e.data);
        showToast(`New client request: "${data.message}"`, 'warning');
      },

      chat_message: (e) => {
        const data = JSON.parse(e.data);

        // Map child client_id to parent client_id if applicable
        const targetClient = (clientsRef.current || []).find(c => c.id === data.client_id);
        const effectiveClientId = (targetClient && targetClient.parent_id) ? targetClient.parent_id : data.client_id;

        // Do not notify if the message is from ourselves
        if (auth && data.message.sender_id === auth.id) {
          addToOpenChat(data.message);
          // Move to the top of recency list
          setClientRecencyOrder(prev => {
            const filtered = prev.filter(id => id !== effectiveClientId);
            return [effectiveClientId, ...filtered];
          });
          return;
        }

        // Move to the top of recency list
        setClientRecencyOrder(prev => {
          const filtered = prev.filter(id => id !== effectiveClientId);
          return [effectiveClientId, ...filtered];
        });

        // On screen it is marked read as it is added; otherwise it is unread
        if (viewedChatId() !== effectiveClientId) syncUnread();

        // Check if the current user was mentioned in the message text
        const isMentioned = auth && 
          data.message.message && 
          new RegExp(`@${auth.name}\\b`, 'i').test(data.message.message);

        // Play chime sound (with different tone for mentions)
        playNotificationSound(false, isMentioned);

        // Find client names
        const client = (clientsRef.current || []).find(c => c.id === effectiveClientId);
        const clientName = client ? client.name : 'Client';

        const sourceClient = (clientsRef.current || []).find(c => c.id === data.client_id);
        const sourceClientName = sourceClient ? sourceClient.name : clientName;

        // Send system browser notification
        const notificationTitle = isMentioned 
          ? `🔔 Mentioned in ${clientName} chat` 
          : `New message in ${clientName} chat`;
        const notificationBody = isMentioned
          ? `You were mentioned by ${data.message.sender_name} for ${sourceClientName}: "${data.message.message}"`
          : `${data.message.sender_name} (${sourceClientName}): "${data.message.message}"`;
        triggerSystemNotification(notificationTitle, notificationBody);

        if (selectedChatClientRef.current && selectedChatClientRef.current.id === effectiveClientId) {
          addToOpenChat(data.message);
          if (isMentioned) {
            showToast(`🔔 ${data.message.sender_name} mentioned you in active chat!`, 'warning');
          } else {
            showToast(`New message from ${data.message.sender_name} in active chat`, 'info');
          }
        } else {
          if (isMentioned) {
            showToast(`🔔 Mentioned by ${data.message.sender_name} in ${clientName} chat!`, 'warning');
          } else {
            showToast(`New message in ${clientName} chat: "${data.message.message.substring(0, 30)}..."`, 'info');
          }
        }
      },
    }, {
      onStatus: (connected) => {
        setSseConnected(connected);
        if (!connected) return;
        refreshChat(); // anything sent while the connection was down
        syncUnread();
      },
    });

    return () => stream.close();
  }, [auth]);

  // Hook to fetch calendar marketing content
  useEffect(() => {
    if (activeTab === 'calendar' && clients.length > 0) {
      fetchCalendarMarketingContent();
    }
  }, [activeTab, calendarClientFilter, clients]);

  // Core Data Fetching
  const fetchTasks = async () => {
    try {
      const res = await authFetch('/api/tasks');
      const data = await res.json();
      if (res.ok) setTasks(data.tasks || []);
    } catch (err) {
      console.error(err);
    }
  };

  const fetchClients = async () => {
    try {
      const res = await authFetch('/api/clients');
      const data = await res.json();
      if (res.ok) {
        const allClients = data.clients || [];
        setClients(allClients);
        const current = allClients.filter(c => c.is_active !== 0);
        if (current.length > 0) {
          // Reports open on the first client; the tab fetches on selection.
          if (!selectedClientForReports || !current.some(c => c.id === selectedClientForReports.id)) {
            setSelectedClientForReports(current[0]);
          }
          if (!selectedScriptClient || !current.some(c => c.id === selectedScriptClient.id)) {
            setSelectedScriptClient(current[0]);
          }
          if (!selectedChatClient || !current.some(c => c.id === selectedChatClient.id)) {
            setSelectedChatClient(current[0]);
            fetchChats(current[0].id);
          }
        } else {
          setSelectedClientForReports(null);
          setSelectedScriptClient(null);
          setSelectedChatClient(null);
        }
      }
    } catch (err) {
      console.error(err);
    }
  };

  const fetchChats = async (clientId) => {
    const request = chatRequestRef.current;
    const number = ++request.number;
    if (request.clientId !== clientId) {
      request.clientId = clientId;
      setChat({ messages: [], hasMore: false });
      setChatLoading(true);
    }
    // Only the newest request counts, so a slow answer can't replace the open chat.
    const isNewest = () => number === request.number;
    try {
      const res = await authFetch(`/api/clients/${clientId}/chats?limit=${CHAT_PAGE}`);
      const data = await res.json();
      if (!isNewest()) return;
      if (!res.ok) throw new Error(data.error);
      // Merged, because a live message can arrive while this was loading.
      setChat(prev => applyNewestPage(prev, data.chats || [], !!data.has_more));
    } catch (err) {
      console.error('Error fetching chats:', err);
      if (isNewest()) showToast(`Could not load the chat: ${err.message}`, 'error');
    } finally {
      if (isNewest()) setChatLoading(false);
    }
  };

  /**
   * Load the page before the oldest message shown, or everything back to
   * untilId when a quoted message is further up. Resolves true once added.
   */
  const loadOlderChats = async (untilId) => {
    const clientId = selectedChatClientRef.current?.id;
    const before = chatRef.current.messages[0]?.id;
    if (!clientId || !before || loadingOlderRef.current) return false;
    loadingOlderRef.current = true;
    try {
      const range = untilId ? `from=${untilId}` : `limit=${CHAT_PAGE}`;
      const res = await authFetch(`/api/clients/${clientId}/chats?before=${before}&${range}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setChat(prev => applyOlderPage(prev, before, data.chats, data.has_more));
      return true;
    } catch (err) {
      showToast(`Could not load earlier messages: ${err.message}`, 'error');
      return false;
    } finally {
      loadingOlderRef.current = false;
    }
  };

  /** Show a message straight away if it belongs to the open chat (a parent's chat includes its brands). */
  const addToOpenChat = (message) => {
    const from = (clientsRef.current || []).find(c => c.id === message.client_id);
    if (selectedChatClientRef.current?.id !== (from?.parent_id || message.client_id)) return;
    setChat(prev => ({ ...prev, messages: mergeMessages(prev.messages, [message]) }));
  };

  /** Load the open chat again, whichever it is by now. */
  const refreshChat = () => {
    if (selectedChatClientRef.current) fetchChats(selectedChatClientRef.current.id);
  };

  const fetchStaffUsers = async () => {
    try {
      const res = await authFetch('/api/auth/users');
      const data = await res.json();
      if (res.ok) setStaffUsers(data.users || []);
    } catch (err) {
      console.error(err);
    }
  };

  const fetchAuditLogs = async (page = 1, limit = 25) => {
    try {
      const offset = (page - 1) * limit;
      const res = await authFetch(`/api/audit-logs?limit=${limit}&offset=${offset}`);
      const data = await res.json();
      if (res.ok) {
        setAuditLogs(data.logs || []);
        setTotalAuditLogs(data.total || 0);
      }
    } catch (err) {
      console.error(err);
    }
  };

  const fetchMarketingData = async (clientId, monthFilter = selectedAdMonth) => {
    try {
      if (!clientId) return;
      const cRes = await authFetch(`/api/clients/${clientId}/marketing/content`);
      if (cRes.ok) {
        const cData = await cRes.json();
        setMarketingContent(cData.content || []);
      }
      const adUrl = `/api/clients/${clientId}/marketing/ads${monthFilter ? `?month=${monthFilter}` : ''}`;
      const adRes = await authFetch(adUrl);
      if (adRes.ok) {
        const adData = await adRes.json();
        setAdCampaigns(adData.ads || []);
        setAdLeadTotals(adData.lead_totals || null);
        if (adData.available_months && adData.available_months.length > 0) {
          setAvailableAdMonths(adData.available_months);
        }
        // Always mirror the month the server actually applied, so the selector label
        // can never claim a month the numbers below it don't belong to.
        if (adData.selected_month) {
          setSelectedAdMonth(adData.selected_month);
        }
      }
      const rRes = await authFetch(`/api/clients/${clientId}/marketing/monthly`);
      if (rRes.ok) {
        const rData = await rRes.json();
        setMonthlyReports(rData.reports || []);
      }
      // Video editors get these read-only, for their assigned clients.
      const sRes = await authFetch(`/api/clients/${clientId}/marketing/scripts`);
      if (sRes.ok) {
        const sData = await sRes.json();
        setMarketingScripts(sData.scripts || []);
      }
    } catch (err) {
      console.error(err);
    }
  };

  const fetchCalendarMarketingContent = async () => {
    try {
      if (calendarClientFilter) {
        const res = await authFetch(`/api/clients/${calendarClientFilter}/marketing/content`);
        const data = await res.json();
        if (res.ok) {
          const client = clients.find(c => c.id === parseInt(calendarClientFilter));
          const normalized = (data.content || []).map(item => ({
            ...item,
            clientName: client ? client.name : 'Client'
          }));
          setCalendarMarketingContent(normalized);
        }
      } else {
        const promises = activeClients.map(async (c) => {
          try {
            const res = await authFetch(`/api/clients/${c.id}/marketing/content`);
            if (res.ok) {
              const data = await res.json();
              return (data.content || []).map(item => ({
                ...item,
                clientName: c.name
              }));
            }
          } catch (e) {
            console.error(`Error fetching calendar content for client ${c.id}:`, e);
          }
          return [];
        });
        const results = await Promise.all(promises);
        setCalendarMarketingContent(results.flat());
      }
    } catch (err) {
      console.error('Error fetching calendar marketing content:', err);
    }
  };

  // Logout
  const handleLogout = async () => {
    try {
      await fetch(`${API_BASE}/api/auth/logout`, { method: 'POST', credentials: 'include' });
      localStorage.removeItem('user');
      setAuth(null);
      navigate('/login');
    } catch (err) {
      console.error(err);
    }
  };

  // --- CONTENT TRACKER MANUAL CRUD ---
  const openContentModal = (content = null, defaultDate = null) => {
    if (content) {
      setEditingContent(content);
      const client = clients.find(c => c.id === content.client_id);
      if (client) {
        setSelectedClientForReports(client);
        fetchMarketingData(client.id);
      }
      setContentFormData(buildContentFormState(content));
    } else {
      setEditingContent(null);
      if (calendarClientFilter) {
        const client = clients.find(c => c.id === parseInt(calendarClientFilter));
        if (client) {
          setSelectedClientForReports(client);
          fetchMarketingData(client.id);
        }
      }
      const videoEditor = staffUsers.find(u => u.role === 'ops_video_editor');
      setContentFormData({
        ...CONTENT_FORM_DEFAULTS,
        date: defaultDate || new Date().toISOString().split('T')[0],
        assigned_to: videoEditor ? String(videoEditor.id) : ''
      });
    }
    setShowContentModal(true);
  };

  const handleContentSubmit = async (e) => {
    e.preventDefault();
    if (!selectedClientForReports) return;

    const url = editingContent 
      ? `/api/clients/${selectedClientForReports.id}/marketing/content/${editingContent.id}`
      : `/api/clients/${selectedClientForReports.id}/marketing/content`;
    const method = editingContent ? 'PATCH' : 'POST';

    const bodyData = buildContentPayload(contentFormData);

    try {
      const res = await authFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyData)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save content row');

      showToast(`Content row ${editingContent ? 'updated' : 'added'} successfully`, 'success');
      setShowContentModal(false);
      fetchMarketingData(selectedClientForReports.id);
      fetchCalendarMarketingContent();
      fetchTasks();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleDeleteContent = async (contentId, skipConfirm = false) => {
    if (!selectedClientForReports || !contentId) return;
    if (!skipConfirm && !window.confirm('Are you sure you want to delete this content item? This action cannot be undone.')) return;

    try {
      const res = await authFetch(`/api/clients/${selectedClientForReports.id}/marketing/content/${contentId}`, {
        method: 'DELETE'
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete content item');

      showToast('Content item deleted successfully', 'success');
      setShowContentModal(false);
      fetchMarketingData(selectedClientForReports.id);
      fetchCalendarMarketingContent();
      fetchTasks();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  // Sort clients by recency of chat messages, then alphabetically
  const sortedClients = React.useMemo(() => {
    const list = [...activeClients];
    list.sort((a, b) => {
      const idxA = clientRecencyOrder.indexOf(a.id);
      const idxB = clientRecencyOrder.indexOf(b.id);
      const hasA = idxA !== -1;
      const hasB = idxB !== -1;
      
      if (hasA && hasB) return idxA - idxB;
      if (hasA) return -1;
      if (hasB) return 1;
      
      const nameA = (a.parent_name ? `${a.parent_name} - ${a.name}` : a.name).toLowerCase();
      const nameB = (b.parent_name ? `${b.parent_name} - ${b.name}` : b.name).toLowerCase();
      return nameA.localeCompare(nameB);
    });
    return list;
  }, [activeClients, clientRecencyOrder]);

  // ---- Sidebar: the pages this role can open, in groups. Badge rules are the
  // ones the old tab row used.
  const today = useToday();
  const workspaceUnseen = sortedClients.reduce((sum, c) => sum + (unseenCounts[c.id] || 0), 0);
  // Logins outside the ops team (the API-only login) get Today alone: not isStaff.
  const page = (show, id, label, icon, badge, title) => (show ? { id, label, icon, badge, title } : null);
  const nav = [
    { group: null, items: [page(true, 'today', 'Today', Sun, activeTab === 'today' ? 0 : today.data?.total, 'What is waiting for you today')] },
    { group: 'Work', items: [
      page(isStaff, 'calendar', 'Calendar', Calendar),
      page(isStaff, 'client-workspaces', 'Client Workspace', MessageSquare, getTabBadgeCount('client-workspaces', workspaceUnseen)),
      page(isAdmin || isSMM, 'leads', 'Leads', UserPlus, leadRemindersDismissed ? 0 : leadRemindersCount, leadRemindersCount ? `${leadRemindersCount} lead follow-up reminder(s)` : undefined),
      page(isAdmin || isSMM || isVideoEditor, 'scripts', 'Scripts', FileText, getTabBadgeCount('scripts', tabCounts.scripts), tabCounts.scripts ? `${tabCounts.scripts} script change(s) pending review` : undefined),
    ] },
    { group: 'Marketing', items: [
      page(isAdmin || isSMM || isVideoEditor, 'reports', 'Marketing Data', FileSpreadsheet),
      page(isAdmin || isSMM, 'seo', 'SEO Monitor', Cpu, getTabBadgeCount('seo', tabCounts.seo), tabCounts.seo ? `${tabCounts.seo} audit(s) due` : undefined),
      page(isAdmin || isSMM, 'ads', 'Ads Monitor', Megaphone, getTabBadgeCount('ads', tabCounts.ads), tabCounts.ads ? `${tabCounts.ads} ads action(s) waiting` : undefined),
      page(isAdmin || isSMM, 'outbound', 'Outbound', Send),
    ] },
    { group: 'Do by hand', items: [
      page(isAdmin, 'sitechanges', 'Site changes', Wrench, getTabBadgeCount('sitechanges', tabCounts.sitechanges), tabCounts.sitechanges ? `${tabCounts.sitechanges} site change(s) to do by hand` : undefined),
      page(canManual, 'manual', 'Manual tasks', ClipboardList, getTabBadgeCount('manual', tabCounts.manual), tabCounts.manual ? `${tabCounts.manual} manual task(s) open` : undefined),
    ] },
    { group: 'Content', items: [
      page(isAdmin || isSMM || isVideoEditor, 'videos', 'Video Monitor', Clapperboard, getTabBadgeCount('videos', tabCounts.videos), tabCounts.videos ? `${tabCounts.videos} video(s) waiting for approval` : undefined),
      page(isAdmin, 'blogmonitor', 'Blog Monitor', ClipboardCheck, getTabBadgeCount('blogmonitor', tabCounts.blogmonitor), tabCounts.blogmonitor ? `${tabCounts.blogmonitor} post(s) waiting for you` : undefined),
      page(isAdmin, 'gaps', 'Gaps', Lightbulb),
      page(isAdmin, 'blog', 'Blogs', PenLine, getTabBadgeCount('blog', tabCounts.blog), tabCounts.blog ? `${tabCounts.blog} draft post(s)` : undefined),
      page(isAdmin, 'casestudies', 'Case Studies', Award),
    ] },
    { group: 'Admin', items: [
      page(isAdmin, 'clients', 'Clients', Folder),
      page(isAdmin, 'accounts', 'Accounts', Landmark),
      page(isAdmin, 'audit', 'Audit Log', Shield),
    ] },
  ].map(g => ({ ...g, items: g.items.filter(Boolean) })).filter(g => g.items.length);
  const navIds = nav.flatMap(g => g.items.map(i => i.id));
  navIdsRef.current = navIds;
  const pageName = (id) => nav.flatMap(g => g.items).find(i => i.id === id)?.label || 'page';

  const alertsButton = (
    <button
      onClick={notificationPermission === 'default' ? handleRequestPermission : toggleSound}
      className={`btn ${soundEnabled && notificationPermission === 'granted' ? 'btn-primary' : 'btn-secondary'}`}
      style={{ padding: '8px 14px', display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '0.82rem' }}
      title={notificationPermission === 'default' ? 'Enable Browser Notifications' : (soundEnabled ? 'Mute Chat Sound' : 'Unmute Chat Sound')}
    >
      {notificationPermission === 'default' ? (
        <><Bell size={16} /><span>Enable Alerts</span></>
      ) : soundEnabled ? (
        <><Bell size={16} style={{ color: 'var(--success)' }} /><span>Alerts On</span></>
      ) : (
        <><BellOff size={16} style={{ color: 'var(--text-muted)' }} /><span>Alerts Muted</span></>
      )}
    </button>
  );

  const liveSync = (
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.75rem', color: 'var(--text-secondary)', flexShrink: 0 }}>
      <span style={{
        width: '8px',
        height: '8px',
        borderRadius: '50%',
        background: sseConnected ? 'var(--success)' : 'var(--danger)',
        boxShadow: sseConnected ? '0 0 10px rgba(16, 185, 129, 0.7)' : '0 0 10px rgba(224, 35, 28, 0.7)'
      }} />
      <span className="ops-live-label" style={{ fontWeight: 700, letterSpacing: '0.04em' }}>{sseConnected ? 'LIVE SYNC' : 'OFFLINE'}</span>
    </div>
  );

  return (
    <OpsShell
      auth={auth}
      roleLabel={roleLabelOf(userRole)}
      nav={nav}
      active={activeTab}
      onSelect={handleTabClick}
      onLogout={handleLogout}
      status={liveSync}
      actions={alertsButton}
    >
      {/* TODAY */}
      {activeTab === 'today' && (
        <TodayPage auth={auth} today={today} onOpen={openFromToday} pageName={pageName} />
      )}

        {/* CLIENT WORKSPACES TAB */}
        {activeTab === 'client-workspaces' && (
          <ChatTab
            auth={auth}
            clients={sortedClients}
            selectedChatClient={selectedChatClient}
            setSelectedChatClient={setSelectedChatClient}
            chatMessages={chatMessages}
            chatLoading={chatLoading}
            chatHasMore={chat.hasMore}
            onLoadOlder={loadOlderChats}
            onMessageSent={addToOpenChat}
            fetchChats={fetchChats}
            tasks={tasks}
            fetchTasks={fetchTasks}
            showToast={showToast}
            formatDateStr={formatDateStr}
            staffUsers={staffUsers}
            unseenCounts={unseenCounts}
          />
        )}

        {activeTab === 'leads' && (isAdmin || isSMM) && (
          <LeadsTab
            auth={auth}
            focus={focus}
            showToast={showToast}
            onRemindersCountChange={setLeadRemindersCount}
            remindersDismissed={leadRemindersDismissed}
            onDismissReminders={() => setLeadRemindersDismissed(true)}
          />
        )}

        {activeTab === 'calendar' && (
          <TasksTab
            auth={auth}
            focus={focus}
            activeTab={activeTab}
            clients={clients}
            staffUsers={staffUsers}
            tasks={tasks}
            fetchTasks={fetchTasks}
            showToast={showToast}
            openContentModal={openContentModal}
            calendarMarketingContent={calendarMarketingContent}
            calendarClientFilter={calendarClientFilter}
            setCalendarClientFilter={setCalendarClientFilter}
            formatDateStr={formatDateStr}
            fetchCalendarMarketingContent={fetchCalendarMarketingContent}
          />
        )}

        {/* CLIENTS TAB (Admin Only) */}
        {activeTab === 'accounts' && isAdmin && (
          <AccountsTab showToast={showToast} focus={focus} />
        )}

        {activeTab === 'clients' && isAdmin && (
          <ClientsTab
            auth={auth}
            clients={clients}
            fetchClients={fetchClients}
            showToast={showToast}
          />
        )}

        {activeTab === 'scripts' && (
          <ScriptTrackerTab
            auth={auth}
            clients={activeClients}
            marketingScripts={marketingScripts}
            fetchMarketingData={fetchMarketingData}
            showToast={showToast}
            selectedScriptClient={selectedScriptClient}
            setSelectedScriptClient={setSelectedScriptClient}
            scriptMonth={scriptMonth}
            setScriptMonth={setScriptMonth}
            fetchTabCounts={fetchTabCounts}
          />
        )}

        {activeTab === 'videos' && (
          <VideoMonitorTab key={focus?.client_id || 'all'} auth={auth} showToast={showToast} focus={focus} fetchTabCounts={fetchTabCounts} />
        )}

        {activeTab === 'reports' && (
          <MarketingDataTab
            auth={auth}
            clients={activeClients}
            marketingContent={marketingContent}
            adCampaigns={adCampaigns}
            availableAdMonths={availableAdMonths}
            selectedAdMonth={selectedAdMonth}
            setSelectedAdMonth={setSelectedAdMonth}
            adLeadTotals={adLeadTotals}
            monthlyReports={monthlyReports}
            fetchMarketingData={fetchMarketingData}
            fetchCalendarMarketingContent={fetchCalendarMarketingContent}
            fetchTasks={fetchTasks}
            showToast={showToast}
            selectedClientForReports={selectedClientForReports}
            setSelectedClientForReports={setSelectedClientForReports}
            formatDateStr={formatDateStr}
            marketingScripts={marketingScripts}
            staffUsers={staffUsers}
          />
        )}


        {/* AUDIT LOGS TAB */}
        {activeTab === 'audit' && (
          <AuditLogsTab
            auth={auth}
            auditLogs={auditLogs}
            totalAuditLogs={totalAuditLogs}
            auditPage={auditPage}
            setAuditPage={setAuditPage}
            auditLimit={auditLimit}
            setAuditLimit={setAuditLimit}
            formatDateStr={formatDateStr}
          />
        )}

        {/* BLOG TAB */}
        {activeTab === 'blog' && (
          <BlogTab showToast={showToast} />
        )}

        {/* BLOG MONITOR TAB */}
        {activeTab === 'blogmonitor' && isAdmin && (
          <BlogMonitorTab showToast={showToast} focus={focus} />
        )}

        {/* CASE STUDIES TAB */}
        {activeTab === 'casestudies' && (
          <CaseStudiesTab showToast={showToast} />
        )}

        {/* SEO MONITOR TAB */}
        {activeTab === 'seo' && (isAdmin || isSMM) && (
          <SeoMonitorTab
            onOpenSiteChanges={isAdmin ? (id) => openFromToday('sitechanges', { client_id: Number(id) || undefined, bucket: 'needs_ok' }) : null}
            auth={auth}
            clients={activeClients}
            showToast={showToast}
          />
        )}

        {/* GAPS: WHAT PEOPLE ASK THAT WE SOLVE, OR COULD */}
        {activeTab === 'gaps' && isAdmin && (
          <GapsTab clients={activeClients} showToast={showToast} />
        )}

        {/* DO BY HAND: SITE CHANGES */}
        {activeTab === 'sitechanges' && isAdmin && (
          <SiteChangesTab showToast={showToast} focus={focus} />
        )}

        {/* DO BY HAND: MANUAL TASKS */}
        {activeTab === 'manual' && canManual && (
          <ManualTasksTab clients={activeClients} showToast={showToast} isAdmin={isAdmin} />
        )}

        {activeTab === 'outbound' && (isAdmin || isSMM) && (
          <OutboundTab auth={auth} clients={activeClients} showToast={showToast} />
        )}

        {/* ADS MONITOR TAB */}
        {activeTab === 'ads' && (isAdmin || isSMM) && (
          <AdsMonitorTab
            auth={auth}
            clients={activeClients}
            showToast={showToast}
          />
        )}



      {showContentModal && (
        <ContentModal
          showContentModal={showContentModal}
          setShowContentModal={setShowContentModal}
          editingContent={editingContent}
          contentFormData={contentFormData}
          setContentFormData={setContentFormData}
          handleContentSubmit={handleContentSubmit}
          handleDeleteContent={handleDeleteContent}
          clients={activeClients}
          staffUsers={staffUsers}
          marketingScripts={marketingScripts}
        />
      )}


    </OpsShell>
  );
}
