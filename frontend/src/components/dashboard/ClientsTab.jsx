import React, { useState, useEffect, useCallback } from 'react';
import { Plus, Trash2, ChevronDown, ChevronRight, Sparkles } from 'lucide-react';
import { authFetch } from '../../api.js';
import ClientBlogPipelineSection from './ClientBlogPipelineSection.jsx';
import GoogleAccessCard from '../GoogleAccessCard.jsx';
import BrainEditor from '../BrainEditor.jsx';
import OutboundSetupForm from '../OutboundSetupForm.jsx';
import ClientBillingCard from './ClientBillingCard.jsx';
import BusinessDetails from './BusinessDetails.jsx';
import { api } from './blogMonitorShared.js';

const EMPTY_ONBOARDING_FIELDS = {
  brand_audience_primary: '', brand_audience_secondary: '', brand_audience_expertise: '',
  brand_positioning: '', brand_editorial_do: '', brand_editorial_dont: '', brand_taboo_phrases: '',
  brand_competitor_differentiation: '',
  persona_tone_funny_serious: 0.5, persona_tone_formal_casual: 0.5,
  persona_tone_respectful_irreverent: 0.5, persona_tone_enthusiastic_matter_of_fact: 0.5,
  persona_sentence_length_mean: 18, persona_sentence_length_std: 6,
  persona_vocabulary_tier: 'professional', persona_contraction_frequency: 0.5, persona_summary_label: 'Key Takeaways',
  brand_niche_keywords: '', brand_publishing_cadence: '',
  ig_on_camera_style: '', ig_signature_phrases: ''
};

// Line-delimited textarea <-> stored JSON-array-as-string convention shared
// with the backend. Nothing here is rendered to a file — a blog skill run
// pulls these same columns live via GET /api/clients/:id/onboarding.
const linesToArray = (text) => (text || '').split('\n').map(s => s.trim()).filter(Boolean);
const arrayToLines = (json) => {
  try {
    const arr = JSON.parse(json || '[]');
    return Array.isArray(arr) ? arr.join('\n') : '';
  } catch {
    return '';
  }
};
const competitorsToLines = (json) => {
  try {
    const arr = JSON.parse(json || '[]');
    return Array.isArray(arr) ? arr.map(c => `${c.name || ''}: ${c.differentiator || ''}`).join('\n') : '';
  } catch {
    return '';
  }
};
const linesToCompetitors = (text) => linesToArray(text).map(line => {
  const idx = line.indexOf(':');
  return idx === -1
    ? { name: line.trim(), differentiator: '' }
    : { name: line.slice(0, idx).trim(), differentiator: line.slice(idx + 1).trim() };
});

export default function ClientsTab({ auth, clients, fetchClients, showToast }) {
  const isAdmin = ['admin', 'super_admin'].includes(auth?.role);

  const [clientSearch, setClientSearch] = useState('');
  const [detailsClient, setDetailsClient] = useState(null);
  const [missing, setMissing] = useState({}); // what each client's business details still lack
  const loadMissing = useCallback(() => { api('/api/manual-tasks/details').then(d => setMissing(d.missing)).catch(() => {}); }, []);
  useEffect(() => { if (isAdmin) loadMissing(); }, [isAdmin, loadMissing]);
  const [showClientModal, setShowClientModal] = useState(false);
  const [editingClient, setEditingClient] = useState(null);
  const [clientFormData, setClientFormData] = useState({
    name: '', contact_person: '', contact_email: '', contact_phone: '',
    parent_id: '', website_url: '', is_ecommerce: false, client_group: '', instagram_url: '', youtube_url: '', gsc_property: '', ga4_property_id: '',
    google_ads_customer_id: '', google_ads_login_customer_id: '', meta_ads_account_id: '', ads_name_prefix: ''
  });

  // Parents start closed; opening one is an explicit click, tracked here.
  const [expandedParents, setExpandedParents] = useState(new Set());
  const toggleParentCollapsed = (id) => {
    setExpandedParents(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  // Group children under their parent company so the table can render them as a
  // collapsible dropdown instead of separate flat rows.
  const childrenByParent = {};
  clients.forEach(c => {
    if (c.parent_id && c.is_active !== 0) {
      if (!childrenByParent[c.parent_id]) childrenByParent[c.parent_id] = [];
      childrenByParent[c.parent_id].push(c);
    }
  });

  const q = clientSearch.trim().toLowerCase();
  const matchesSearch = (c) => !q || c.name.toLowerCase().includes(q);
  // The Parent Company picker allows chaining a client under another client that
  // already has its own parent, so a group can be more than one level deep —
  // check the whole subtree, not just direct children.
  const subtreeMatchesSearch = (c) => matchesSearch(c) || (childrenByParent[c.id] || []).some(subtreeMatchesSearch);

  // A company whose parent is a past client still needs its own row.
  const activeIds = new Set(clients.filter(c => c.is_active !== 0).map(c => c.id));
  const topLevelClients = clients
    .filter(c => activeIds.has(c.id) && !activeIds.has(c.parent_id))
    .filter(subtreeMatchesSearch);

  const pastClients = clients.filter(c => c.is_active === 0);
  const matchingPastClients = pastClients.filter(matchesSearch);
  const [showPast, setShowPast] = useState(false);
  const pastOpen = showPast || (!!q && matchingPastClients.length > 0);

  const openClientModal = (client = null) => {
    if (client) {
      setEditingClient(client);
      setClientFormData({
        name: client.name,
        contact_person: client.contact_person || '',
        contact_email: client.contact_email || '',
        contact_phone: client.contact_phone || '',
        parent_id: client.parent_id || '',
        website_url: client.website_url || '',
        is_ecommerce: !!client.is_ecommerce,
        client_group: client.client_group || '',
        instagram_url: client.instagram_url || '',
        youtube_url: client.youtube_url || '',
        gsc_property: client.gsc_property || '',
        ga4_property_id: client.ga4_property_id || '',
        google_ads_customer_id: client.google_ads_customer_id || '',
        google_ads_login_customer_id: client.google_ads_login_customer_id || '',
        meta_ads_account_id: client.meta_ads_account_id || '',
        ads_name_prefix: client.ads_name_prefix || ''
      });
    } else {
      setEditingClient(null);
      setClientFormData({
        name: '', contact_person: '', contact_email: '', contact_phone: '',
        parent_id: '', website_url: '', is_ecommerce: false, client_group: '', instagram_url: '', youtube_url: '', gsc_property: '', ga4_property_id: '',
        google_ads_customer_id: '', google_ads_login_customer_id: '', meta_ads_account_id: '', ads_name_prefix: ''
      });
    }
    setShowClientModal(true);
  };

  const handleClientSubmit = async (e) => {
    e.preventDefault();
    const url = editingClient ? `/api/clients/${editingClient.id}` : '/api/clients';
    const method = editingClient ? 'PATCH' : 'POST';
    const clientPayload = clientFormData;
    try {
      const res = await authFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(clientPayload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      showToast(`Client ${editingClient ? 'updated' : 'created'} successfully`, 'success');
      setShowClientModal(false);
      fetchClients();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const togglePortal = async (client, enable) => {
    try {
      const res = await authFetch(`/api/clients/${client.id}/portal`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ portal_enabled: enable ? 1 : 0 })
      });
      if (!res.ok) throw new Error('Failed to update portal state');
      showToast(`Portal ${enable ? 'enabled' : 'disabled'}`, 'success');
      fetchClients();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const toggleFlag = async (client, field, enable) => {
    try {
      const res = await authFetch(`/api/clients/${client.id}/flags`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [field]: enable ? 1 : 0 })
      });
      if (!res.ok) throw new Error('Failed to update flag');
      showToast(`${field.replace('_enabled', '')} ${enable ? 'enabled' : 'disabled'} for ${client.name}`, 'success');
      fetchClients();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const generatePortalToken = async (client) => {
    try {
      const res = await authFetch(`/api/clients/${client.id}/portal/token`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      showToast('New secure token generated', 'success');
      fetchClients();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const setPortalPin = async (client) => {
    const pin = prompt('Enter a new 4-digit PIN for the client (leave empty to disable PIN protection):');
    if (pin === null) return;
    try {
      const res = await authFetch(`/api/clients/${client.id}/portal/pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: pin || null })
      });
      if (!res.ok) throw new Error('Failed to set PIN');
      showToast(pin ? 'PIN updated successfully' : 'PIN protection removed', 'success');
      fetchClients();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const [showOnboardingModal, setShowOnboardingModal] = useState(false);
  const [onboardingClient, setOnboardingClient] = useState(null);
  const [onboardingForm, setOnboardingForm] = useState(EMPTY_ONBOARDING_FIELDS);
  const [onboardingMeta, setOnboardingMeta] = useState({ brand_onboarded_at: null });
  const [onboardingSaving, setOnboardingSaving] = useState(false);

  const openOnboardingModal = async (client) => {
    setOnboardingClient(client);
    setShowOnboardingModal(true);
    try {
      const res = await authFetch(`/api/clients/${client.id}/onboarding`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load onboarding data');
      setOnboardingForm({
        brand_audience_primary: data.brand_audience_primary || '',
        brand_audience_secondary: data.brand_audience_secondary || '',
        brand_audience_expertise: data.brand_audience_expertise || '',
        brand_positioning: data.brand_positioning || '',
        brand_editorial_do: arrayToLines(data.brand_editorial_do),
        brand_editorial_dont: arrayToLines(data.brand_editorial_dont),
        brand_taboo_phrases: arrayToLines(data.brand_taboo_phrases),
        brand_competitor_differentiation: competitorsToLines(data.brand_competitor_differentiation),
        persona_tone_funny_serious: data.persona_tone_funny_serious ?? 0.5,
        persona_tone_formal_casual: data.persona_tone_formal_casual ?? 0.5,
        persona_tone_respectful_irreverent: data.persona_tone_respectful_irreverent ?? 0.5,
        persona_tone_enthusiastic_matter_of_fact: data.persona_tone_enthusiastic_matter_of_fact ?? 0.5,
        persona_sentence_length_mean: data.persona_sentence_length_mean ?? 18,
        persona_sentence_length_std: data.persona_sentence_length_std ?? 6,
        persona_vocabulary_tier: data.persona_vocabulary_tier || 'professional',
        persona_contraction_frequency: data.persona_contraction_frequency ?? 0.5,
        persona_summary_label: data.persona_summary_label || 'Key Takeaways',
        brand_niche_keywords: arrayToLines(data.brand_niche_keywords),
        brand_publishing_cadence: data.brand_publishing_cadence || '',
        ig_on_camera_style: data.ig_on_camera_style || '',
        ig_signature_phrases: data.ig_signature_phrases || ''
      });
      setOnboardingMeta({ brand_onboarded_at: data.brand_onboarded_at });
    } catch (err) {
      showToast(err.message, 'error');
      setShowOnboardingModal(false);
    }
  };

  const saveOnboarding = async () => {
    setOnboardingSaving(true);
    try {
      const payload = {
        ...onboardingForm,
        brand_editorial_do: linesToArray(onboardingForm.brand_editorial_do),
        brand_editorial_dont: linesToArray(onboardingForm.brand_editorial_dont),
        brand_taboo_phrases: linesToArray(onboardingForm.brand_taboo_phrases),
        brand_competitor_differentiation: linesToCompetitors(onboardingForm.brand_competitor_differentiation),
        brand_niche_keywords: linesToArray(onboardingForm.brand_niche_keywords),
      };
      const res = await authFetch(`/api/clients/${onboardingClient.id}/onboarding`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save onboarding');
      setOnboardingMeta({ brand_onboarded_at: data.brand_onboarded_at });
      showToast('Onboarding saved', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setOnboardingSaving(false);
    }
  };

  const copyKickoffPrompt = () => {
    const keywords = linesToArray(onboardingForm.brand_niche_keywords).join(', ') || '[niche/seed keywords not set]';
    const cadence = onboardingForm.brand_publishing_cadence || '[publishing cadence not set]';
    const prompt = `Run blog-cluster and blog-calendar for ${onboardingClient.name}.\n\nNiche/seed keywords: ${keywords}\nDesired publishing cadence/content mix: ${cadence}\n\nLoad this client's BRAND.md and VOICE.md (generated via the Hyphening portal onboarding form) as project context first, then produce a topic cluster + publishing plan, followed by an editorial calendar.`;
    navigator.clipboard.writeText(prompt);
    showToast('Kickoff prompt copied — paste it into a Claude session to run blog-cluster/blog-calendar manually (no automated worker exists for this yet)', 'success');
  };

  const setClientActive = async (client, active) => {
    try {
      const res = await authFetch(`/api/clients/${client.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: active ? 1 : 0 })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update client');
      showToast(active ? `${client.name} is an active client again` : `${client.name} moved to Past clients`, 'success');
      setShowClientModal(false);
      fetchClients();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleDeleteClient = async (client) => {
    if (!client) return;
    const confirmed = window.confirm(
      `Are you sure you want to permanently delete "${client.name}"?\n\nThis will remove the client, client portal credentials, and all associated marketing content, scripts, leads, campaigns, and tasks.\n\nThis action cannot be undone.`
    );
    if (!confirmed) return;

    try {
      const res = await authFetch(`/api/clients/${client.id}`, {
        method: 'DELETE'
      });
      const data = await res.json();
      if (res.status === 409 && data.code === 'HAS_INVOICES') {
        if (client.is_active === 0) {
          showToast(`${data.error} It stays in Past clients.`, 'error');
        } else if (window.confirm(`${data.error}\n\nMove it to Past clients instead? It leaves every list and dropdown, its client portal closes, and its invoices stay in Accounts. You can restore it later.`)) {
          await setClientActive(client, false);
        }
        return;
      }
      if (!res.ok) throw new Error(data.error || 'Failed to delete client');
      showToast(`Client "${client.name}" deleted successfully`, 'success');
      setShowClientModal(false);
      fetchClients();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const renderClientRow = (client, { depth = 0, hasChildren = false, isCollapsed = false } = {}) => (
    <tr key={client.id} style={depth > 0 ? { background: 'rgba(255, 255, 255, 0.015)' } : undefined}>
      <td style={{ fontWeight: 'bold' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', paddingLeft: depth * 22 }}>
          {hasChildren ? (
            <button
              onClick={() => toggleParentCollapsed(client.id)}
              aria-label={isCollapsed ? 'Expand companies' : 'Collapse companies'}
              style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, display: 'flex', color: 'var(--text-muted)' }}
            >
              {isCollapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
            </button>
          ) : depth > 0 ? (
            <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>↳</span>
          ) : null}
          <span>{client.name}</span>
          {hasChildren && (
            <span className="badge badge-info" style={{ fontSize: '0.65rem', padding: '1px 6px' }}>
              {(childrenByParent[client.id] || []).length}
            </span>
          )}
        </div>
      </td>
      <td>
        <div>{client.contact_person}</div>
        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{client.contact_email}</div>
      </td>
      <td>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          {client.website_url && (
            <a href={client.website_url} target="_blank" rel="noreferrer" style={{ fontSize: '0.75rem', textDecoration: 'underline', color: 'var(--accent)' }}>Website</a>
          )}
          {client.instagram_url && (
            <a href={client.instagram_url} target="_blank" rel="noreferrer" style={{ fontSize: '0.75rem', textDecoration: 'underline', color: 'var(--accent)' }}>Instagram</a>
          )}
          {client.youtube_url && (
            <a href={client.youtube_url} target="_blank" rel="noreferrer" style={{ fontSize: '0.75rem', textDecoration: 'underline', color: 'var(--accent)' }}>YouTube</a>
          )}
        </div>
      </td>
      <td>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span className={`badge badge-${client.portal_enabled ? 'success' : 'muted'}`}>
              {client.portal_enabled ? 'Enabled' : 'Disabled'}
            </span>
            <button
              onClick={() => togglePortal(client, !client.portal_enabled)}
              className="btn btn-secondary"
              style={{ padding: '2px 6px', fontSize: '0.7rem' }}
            >
              {client.portal_enabled ? 'Disable' : 'Enable'}
            </button>
          </div>
          {!!client.portal_enabled && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              {client.portal_token ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <button
                    onClick={() => {
                      const url = `${window.location.origin}/portal/${client.portal_token}`;
                      navigator.clipboard.writeText(url);
                      showToast('Portal link copied to clipboard!', 'success');
                    }}
                    className="btn btn-primary"
                    style={{ padding: '4px 8px', fontSize: '0.75rem', width: 'fit-content' }}
                  >
                    Copy Portal Link
                  </button>
                  <button
                    onClick={() => {
                      const url = `${window.location.origin}/api/portal/${client.portal_token}/leads/capture`;
                      navigator.clipboard.writeText(url);
                      showToast('Lead capture webhook URL copied!', 'success');
                    }}
                    className="btn btn-primary"
                    style={{ padding: '4px 8px', fontSize: '0.75rem', width: 'fit-content', background: '#0ea5e9', border: 'none' }}
                    title="Copy Lead Capture Webhook API URL for Ads Manager"
                  >
                    Copy Webhook URL
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => generatePortalToken(client)}
                  className="btn btn-secondary"
                  style={{ padding: '4px 8px', fontSize: '0.75rem', width: 'fit-content' }}
                >
                  Generate Token
                </button>
              )}
              <button
                onClick={() => setPortalPin(client)}
                className="btn btn-secondary"
                style={{ padding: '4px 8px', fontSize: '0.75rem', width: 'fit-content' }}
              >
                {client.has_portal_pin ? 'Change PIN' : 'Set PIN'}
              </button>
            </div>
          )}
        </div>
      </td>
      <td>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          {[
            { field: 'blog_enabled', label: 'Blog' },
            { field: 'seo_enabled', label: 'SEO' },
            { field: 'ads_enabled', label: 'Ads' },
            { field: 'outbound_enabled', label: 'Outbound' },
          ].map(({ field, label }) => (
            <div key={field} style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span className={`badge badge-${client[field] ? 'success' : 'muted'}`} style={{ minWidth: '28px', textAlign: 'center' }}>
                {label}
              </span>
              <button
                onClick={() => toggleFlag(client, field, !client[field])}
                className="btn btn-secondary"
                style={{ padding: '2px 6px', fontSize: '0.7rem' }}
                title={`${client[field] ? 'Disable' : 'Enable'} ${label} for ${client.name}`}
              >
                {client[field] ? 'On' : 'Off'}
              </button>
            </div>
          ))}
        </div>
      </td>
      <td>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '6px' }}>
          <button onClick={() => openClientModal(client)} className="btn btn-secondary" style={{ padding: '6px 10px', fontSize: '0.8rem' }}>
            Edit
          </button>
          <button
            onClick={() => setDetailsClient(client)}
            className="btn btn-secondary"
            style={{ padding: '6px 10px', fontSize: '0.8rem', whiteSpace: 'nowrap' }}
            aria-label={`Business details of ${client.name}`}
            title={missing[client.id]?.length ? `Missing: ${missing[client.id].join(', ')}` : `Logo, services and contact details of ${client.name}`}
          >
            Details{missing[client.id]?.length > 0 && <span style={{ color: '#facc15', marginLeft: '6px' }}>{missing[client.id].length} missing</span>}
          </button>
          <button
            onClick={() => openOnboardingModal(client)}
            className="btn btn-secondary"
            style={{ padding: '6px 10px', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
            title={`Brand/voice onboarding for ${client.name}`}
          >
            <Sparkles size={13} /> Onboarding
          </button>
          <button
            onClick={() => handleDeleteClient(client)}
            className="btn btn-danger"
            style={{ padding: '6px 10px', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
            title={`Delete ${client.name}`}
          >
            <Trash2 size={13} /> Delete
          </button>
        </div>
      </td>
    </tr>
  );

  const renderClientTree = (client, depth = 0) => {
    const kids = childrenByParent[client.id] || [];
    // While searching, force parents open so a matching child isn't hidden
    // behind a closed dropdown; otherwise respect the manual toggle (closed by default).
    const isCollapsed = q ? false : !expandedParents.has(client.id);
    return (
      <React.Fragment key={client.id}>
        {renderClientRow(client, { depth, hasChildren: kids.length > 0, isCollapsed })}
        {kids.length > 0 && !isCollapsed && kids.map(child => renderClientTree(child, depth + 1))}
      </React.Fragment>
    );
  };

  if (!isAdmin) return null;

  return (
    <div style={{ textAlign: 'left' }}>
      <div className="dashboard-toolbar">
        <div className="dashboard-toolbar-search">
          <input
            type="text"
            className="form-control"
            placeholder="Filter clients..."
            value={clientSearch}
            onChange={(e) => setClientSearch(e.target.value)}
          />
        </div>
        <button onClick={() => openClientModal()} className="btn btn-primary">
          <Plus size={16} /> Add Client
        </button>
      </div>

      <div className="table-container">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Contact Info</th>
              <th>Links</th>
              <th>Client Portal</th>
              <th>Publishing</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {topLevelClients.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ textAlign: 'center', padding: '24px', color: 'var(--text-muted)' }}>No clients found</td>
              </tr>
            ) : (
              topLevelClients.map(client => renderClientTree(client))
            )}
          </tbody>
        </table>
      </div>

      {pastClients.length > 0 && (
        <div style={{ marginTop: '20px' }}>
          <button
            type="button"
            className="btn btn-secondary"
            aria-expanded={pastOpen}
            onClick={() => setShowPast(v => !v)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
          >
            {pastOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />} Past clients ({pastClients.length})
          </button>
          {pastOpen && (
            <>
              <p style={{ margin: '10px 0', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                Left out of every other tab and dropdown. Their invoices stay in Accounts, so a client with invoices can't be deleted.
              </p>
              <div className="table-container">
                <table>
                  <thead>
                    <tr><th>Name</th><th>Contact Info</th><th>Actions</th></tr>
                  </thead>
                  <tbody>
                    {matchingPastClients.length === 0 ? (
                      <tr>
                        <td colSpan={3} style={{ textAlign: 'center', padding: '24px', color: 'var(--text-muted)' }}>No past clients match</td>
                      </tr>
                    ) : matchingPastClients.map(client => (
                      <tr key={client.id}>
                        <td style={{ fontWeight: 'bold' }}>{client.name}</td>
                        <td>
                          <div>{client.contact_person}</div>
                          <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{client.contact_email}</div>
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: '8px' }}>
                            <button onClick={() => setClientActive(client, true)} className="btn btn-secondary" style={{ padding: '6px 10px', fontSize: '0.8rem' }}>
                              Restore
                            </button>
                            <button onClick={() => openClientModal(client)} className="btn btn-secondary" style={{ padding: '6px 10px', fontSize: '0.8rem' }}>
                              Edit
                            </button>
                            <button
                              onClick={() => handleDeleteClient(client)}
                              className="btn btn-danger"
                              style={{ padding: '6px 10px', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                              title={`Delete ${client.name}`}
                            >
                              <Trash2 size={13} /> Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {showClientModal && (
        <div className="modal-overlay" onClick={() => setShowClientModal(false)}>
          <div className="modal-content glass-premium" onClick={e => e.stopPropagation()} style={{ textAlign: 'left', width: '100%', maxWidth: '700px', maxHeight: '90vh', overflowY: 'auto' }}>
            <h2>{editingClient ? 'Edit Client' : 'Add Client'}</h2>
            <form onSubmit={handleClientSubmit} style={{ marginTop: '20px' }}>
              <div className="form-group" style={{ marginBottom: '16px' }}>
                <label className="form-label">Client Name</label>
                <input type="text" className="form-control" value={clientFormData.name} onChange={e => setClientFormData({...clientFormData, name: e.target.value})} required />
              </div>

              <div className="form-group" style={{ marginBottom: '16px' }}>
                <label className="form-label">Parent Company / Group</label>
                <select className="form-control" value={clientFormData.parent_id || ''} onChange={e => setClientFormData({...clientFormData, parent_id: e.target.value})}>
                  <option value="">None (Standalone Client)</option>
                  {clients.filter(c => !editingClient || c.id !== editingClient.id).map(c => (
                    <option key={c.id} value={c.id}>{c.parent_name ? `${c.parent_name} - ${c.name}` : c.name}</option>
                  ))}
                </select>
              </div>

              <div className="form-grid-3">
                <div className="form-group">
                  <label className="form-label">Contact Person</label>
                  <input type="text" className="form-control" value={clientFormData.contact_person} onChange={e => setClientFormData({...clientFormData, contact_person: e.target.value})} />
                </div>
                <div className="form-group">
                  <label className="form-label">Email</label>
                  <input type="email" className="form-control" value={clientFormData.contact_email} onChange={e => setClientFormData({...clientFormData, contact_email: e.target.value})} />
                </div>
                <div className="form-group">
                  <label className="form-label">Phone</label>
                  <input type="text" className="form-control" value={clientFormData.contact_phone} onChange={e => setClientFormData({...clientFormData, contact_phone: e.target.value})} />
                </div>
              </div>

              <h4 style={{ margin: '16px 0 8px', borderBottom: '1px solid var(--border-color)', paddingBottom: '4px' }}>Public Profile Links</h4>
              <div className="form-grid-3">
                <div className="form-group">
                  <label className="form-label">Website URL</label>
                  <input type="url" className="form-control" placeholder="https://..." value={clientFormData.website_url} onChange={e => setClientFormData({...clientFormData, website_url: e.target.value})} />
                </div>
                <div className="form-group">
                  <label className="form-label">Instagram Profile URL</label>
                  <input type="url" className="form-control" placeholder="https://..." value={clientFormData.instagram_url} onChange={e => setClientFormData({...clientFormData, instagram_url: e.target.value})} />
                </div>
                <div className="form-group">
                  <label className="form-label">YouTube Channel URL</label>
                  <input type="url" className="form-control" placeholder="https://..." value={clientFormData.youtube_url} onChange={e => setClientFormData({...clientFormData, youtube_url: e.target.value})} />
                </div>
              </div>

              <div className="form-group" style={{ marginBottom: '12px' }}>
                <label className="form-label">E-commerce business?</label>
                <select className="form-control" style={{ maxWidth: '320px' }} value={clientFormData.is_ecommerce ? 'yes' : 'no'}
                  onChange={e => setClientFormData({ ...clientFormData, is_ecommerce: e.target.value === 'yes' })}>
                  <option value="no">No</option>
                  <option value="yes">Yes, sells products online</option>
                </select>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                  Yes turns on the e-commerce SEO skill (product schema, Shopping, marketplaces) for this client.
                </span>
              </div>

              <div className="form-group" style={{ marginBottom: '12px' }}>
                <label className="form-label">Client group</label>
                <select className="form-control" style={{ maxWidth: '320px' }} value={clientFormData.client_group}
                  onChange={e => setClientFormData({ ...clientFormData, client_group: e.target.value })}>
                  <option value="">Not set</option>
                  <option value="healthcare">Healthcare (regulated)</option>
                  <option value="b2b_saas">B2B software</option>
                  <option value="b2b_services">B2B services</option>
                  <option value="consumer_local">Local consumer business</option>
                  <option value="ecommerce">E-commerce</option>
                </select>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                  Decides which marketing cards fit. Healthcare clients never get cold outbound.
                </span>
              </div>

              <h4 style={{ margin: '16px 0 8px', borderBottom: '1px solid var(--border-color)', paddingBottom: '4px' }}>SEO Data Sources</h4>
              <p style={{ margin: '0 0 10px', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                Stored per client, never shared. A global default would return one client's search
                data during another client's audit. Grant{' '}
                <code style={{ fontSize: '0.72rem' }}>claudeseo@fit-sanctum-454909-s0.iam.gserviceaccount.com</code>{' '}
                access in each property first.
              </p>
              <div className="form-grid-2">
                <div className="form-group">
                  <label className="form-label">Search Console Property</label>
                  <input
                    type="text"
                    className="form-control"
                    placeholder="sc-domain:example.com or https://www.example.com/"
                    value={clientFormData.gsc_property}
                    onChange={e => setClientFormData({...clientFormData, gsc_property: e.target.value})}
                  />
                  <small style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                    Copy the exact form shown in Search Console — a domain property and a URL-prefix
                    property are different and not interchangeable.
                  </small>
                </div>
                <div className="form-group">
                  <label className="form-label">GA4 Property ID</label>
                  <input
                    type="text"
                    className="form-control"
                    placeholder="370846881"
                    value={clientFormData.ga4_property_id}
                    onChange={e => setClientFormData({...clientFormData, ga4_property_id: e.target.value})}
                  />
                  <small style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                    GA4 → Admin → Property Settings. The plain number, not the G- measurement ID.
                  </small>
                </div>
              </div>

              {/* Labels, not connections.
                  Sitting under a heading that said "Read by the Ads Monitor",
                  these read as a data source — an account ID was entered and
                  campaign data was expected to appear. Nothing in this system
                  talks to Google Ads or Meta, so the heading now says what
                  these are and the note says where the numbers actually come
                  from. */}
              <h4 style={{ margin: '20px 0 4px', fontSize: '0.95rem', fontWeight: 700, color: 'var(--text-primary)', fontFamily: 'Space Grotesk, sans-serif' }}>
                Ad accounts
              </h4>
              <div style={{
                margin: '0 0 12px', padding: '8px 10px', borderRadius: 6,
                background: 'rgba(74, 222, 128, 0.06)',
                border: '1px solid rgba(74, 222, 128, 0.22)',
                fontSize: '0.76rem', color: 'rgba(223, 231, 224, 0.8)', lineHeight: 1.5,
              }}>
                <strong style={{ color: '#4ade80' }}>Google and Meta ads import from their accounts.</strong>{' '}
                Set the account ID and the Ads Monitor pulls campaigns, spend and results when you
                press Sync, or daily if Ads is set to Auto. It only reads; it never changes an ad.
                <br />
                <span style={{ color: 'var(--text-muted)' }}>
                  Rows entered by hand under Marketing Data → Ad Campaigns Performance are never
                  overwritten by a sync.
                </span>
              </div>

              <div className="form-grid-2">
                <div className="form-group">
                  <label className="form-label">Google Ads Customer ID</label>
                  <input
                    type="text"
                    className="form-control"
                    placeholder="123-456-7890"
                    value={clientFormData.google_ads_customer_id}
                    onChange={e => setClientFormData({...clientFormData, google_ads_customer_id: e.target.value})}
                  />
                  <small style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                    10 digits, no dashes. This is what the sync reads — set it and the Ads Monitor
                    starts importing this account's campaigns.
                  </small>
                </div>
                <div className="form-group">
                  <label className="form-label">Google Ads Manager ID <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>— optional</span></label>
                  <input
                    type="text"
                    className="form-control"
                    placeholder="Only if reached through an MCC"
                    value={clientFormData.google_ads_login_customer_id}
                    onChange={e => setClientFormData({...clientFormData, google_ads_login_customer_id: e.target.value})}
                  />
                  <small style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                    Leave blank when the account is accessed directly. If it sits under a manager
                    account and this is missing, the sync fails with a permission error that never
                    mentions the real cause.
                  </small>
                </div>
                <div className="form-group">
                  <label className="form-label">Meta Ads Account ID</label>
                  <input
                    type="text"
                    className="form-control"
                    placeholder="act_1234567890"
                    value={clientFormData.meta_ads_account_id}
                    onChange={e => setClientFormData({...clientFormData, meta_ads_account_id: e.target.value})}
                  />
                  <small style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                    From Meta Ads Manager. Clients can share one account when each has its own
                    campaign name prefix.
                  </small>
                </div>
                <div className="form-group">
                  <label className="form-label">Campaign name prefix</label>
                  <input
                    type="text"
                    className="form-control"
                    placeholder="e.g. Muse-ing"
                    value={clientFormData.ads_name_prefix}
                    onChange={e => setClientFormData({...clientFormData, ads_name_prefix: e.target.value})}
                  />
                  <small style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                    Only campaigns starting with this are imported for this client, such as
                    “Muse-ing | Anish Ahuja | Booking | Jan 2027”. Leave blank when the client has an
                    ad account of its own.
                  </small>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '12px', justifyContent: 'space-between', alignItems: 'center', marginTop: '16px' }}>
                {editingClient ? (
                  <button
                    type="button"
                    className="btn btn-danger"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem' }}
                    onClick={() => handleDeleteClient(editingClient)}
                  >
                    <Trash2 size={15} /> Delete Client
                  </button>
                ) : <div />}
                <div style={{ display: 'flex', gap: '12px' }}>
                  <button type="button" className="btn btn-secondary" onClick={() => setShowClientModal(false)}>Cancel</button>
                  <button type="submit" className="btn btn-primary">{editingClient ? 'Update Client' : 'Save Client'}</button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {detailsClient && (
        <div className="modal-overlay" onClick={() => setDetailsClient(null)}>
          <div className="modal-content glass-premium" onClick={e => e.stopPropagation()} style={{ textAlign: 'left', width: '100%', maxWidth: '760px', maxHeight: '90vh', overflowY: 'auto' }}>
            <h2>Business details: {detailsClient.name}</h2>
            <p style={{ margin: '4px 0 12px', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
              What directories ask for, filled in by the Hyphening form filler. The same details as in Manual tasks → Directory sign-ups.
            </p>
            <BusinessDetails clientId={detailsClient.id} showToast={showToast} onSaved={loadMissing} />
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '12px' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setDetailsClient(null)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {showOnboardingModal && onboardingClient && (
        <div className="modal-overlay" onClick={() => setShowOnboardingModal(false)}>
          <div className="modal-content glass-premium" onClick={e => e.stopPropagation()} style={{ textAlign: 'left', width: '100%', maxWidth: '760px', maxHeight: '90vh', overflowY: 'auto' }}>
            <h2>Onboarding — {onboardingClient.name}</h2>
            <p style={{ margin: '4px 0 16px', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
              Captured once here, then pulled live by the blog pipeline whenever it needs this
              client's brand/voice — same pattern as the Blog/SEO/Ads flags above. Nothing is
              generated to a file, so it's always current with whatever's saved here.
              {onboardingMeta.brand_onboarded_at && (
                <> Last saved {new Date(onboardingMeta.brand_onboarded_at).toLocaleString()}.</>
              )}
            </p>

            <h4 style={{ margin: '16px 0 8px', borderBottom: '1px solid var(--border-color)', paddingBottom: '4px' }}>Brand (→ BRAND.md)</h4>
            <div className="form-grid-3" style={{ marginBottom: '12px' }}>
              <div className="form-group">
                <label className="form-label">Primary Audience</label>
                <input type="text" className="form-control" placeholder="Who the content is for" value={onboardingForm.brand_audience_primary} onChange={e => setOnboardingForm({ ...onboardingForm, brand_audience_primary: e.target.value })} />
              </div>
              <div className="form-group">
                <label className="form-label">Secondary Audience</label>
                <input type="text" className="form-control" value={onboardingForm.brand_audience_secondary} onChange={e => setOnboardingForm({ ...onboardingForm, brand_audience_secondary: e.target.value })} />
              </div>
              <div className="form-group">
                <label className="form-label">Audience Expertise</label>
                <input type="text" className="form-control" placeholder="e.g. beginner, informed patient" value={onboardingForm.brand_audience_expertise} onChange={e => setOnboardingForm({ ...onboardingForm, brand_audience_expertise: e.target.value })} />
              </div>
            </div>
            <div className="form-group" style={{ marginBottom: '12px' }}>
              <label className="form-label">Positioning <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>— how they want to be positioned vs. competitors</span></label>
              <textarea className="form-control" rows="2" value={onboardingForm.brand_positioning} onChange={e => setOnboardingForm({ ...onboardingForm, brand_positioning: e.target.value })} />
            </div>
            <div className="form-grid-2" style={{ marginBottom: '12px' }}>
              <div className="form-group">
                <label className="form-label">Always Do <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>— one per line</span></label>
                <textarea className="form-control" rows="3" value={onboardingForm.brand_editorial_do} onChange={e => setOnboardingForm({ ...onboardingForm, brand_editorial_do: e.target.value })} />
              </div>
              <div className="form-group">
                <label className="form-label">Never Do <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>— topics/claims/framing to avoid</span></label>
                <textarea className="form-control" rows="3" value={onboardingForm.brand_editorial_dont} onChange={e => setOnboardingForm({ ...onboardingForm, brand_editorial_dont: e.target.value })} />
              </div>
            </div>
            <div className="form-grid-2" style={{ marginBottom: '12px' }}>
              <div className="form-group">
                <label className="form-label">Taboo Phrases <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>— one per line</span></label>
                <textarea className="form-control" rows="3" value={onboardingForm.brand_taboo_phrases} onChange={e => setOnboardingForm({ ...onboardingForm, brand_taboo_phrases: e.target.value })} />
              </div>
              <div className="form-group">
                <label className="form-label">Competitor Differentiation <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>— one per line, "Name: how we're different"</span></label>
                <textarea className="form-control" rows="3" placeholder={'Competitor X: faster turnaround'} value={onboardingForm.brand_competitor_differentiation} onChange={e => setOnboardingForm({ ...onboardingForm, brand_competitor_differentiation: e.target.value })} />
              </div>
            </div>

            <h4 style={{ margin: '20px 0 8px', borderBottom: '1px solid var(--border-color)', paddingBottom: '4px' }}>Persona (→ persona.json / VOICE.md)</h4>
            <div className="form-grid-2" style={{ marginBottom: '12px' }}>
              {[
                { field: 'persona_tone_funny_serious', left: 'Funny', right: 'Serious' },
                { field: 'persona_tone_formal_casual', left: 'Formal', right: 'Casual' },
                { field: 'persona_tone_respectful_irreverent', left: 'Respectful', right: 'Irreverent' },
                { field: 'persona_tone_enthusiastic_matter_of_fact', left: 'Enthusiastic', right: 'Matter-of-fact' },
              ].map(({ field, left, right }) => (
                <div className="form-group" key={field}>
                  <label className="form-label" style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 400 }}>
                    <span>{left}</span><span>{right}</span>
                  </label>
                  <input type="range" min="0" max="1" step="0.1" value={onboardingForm[field]} onChange={e => setOnboardingForm({ ...onboardingForm, [field]: parseFloat(e.target.value) })} style={{ width: '100%' }} />
                </div>
              ))}
            </div>
            <div className="form-grid-3" style={{ marginBottom: '12px' }}>
              <div className="form-group">
                <label className="form-label">Vocabulary Tier</label>
                <select className="form-control" value={onboardingForm.persona_vocabulary_tier} onChange={e => setOnboardingForm({ ...onboardingForm, persona_vocabulary_tier: e.target.value })}>
                  <option value="consumer">Consumer</option>
                  <option value="professional">Professional</option>
                  <option value="technical">Technical</option>
                </select>
              </div>
              <div className="form-group">
                <label className="form-label">Sentence Length — Mean</label>
                <input type="number" className="form-control" value={onboardingForm.persona_sentence_length_mean} onChange={e => setOnboardingForm({ ...onboardingForm, persona_sentence_length_mean: parseInt(e.target.value) || 0 })} />
              </div>
              <div className="form-group">
                <label className="form-label">Sentence Length — Std Dev</label>
                <input type="number" className="form-control" value={onboardingForm.persona_sentence_length_std} onChange={e => setOnboardingForm({ ...onboardingForm, persona_sentence_length_std: parseInt(e.target.value) || 0 })} />
              </div>
            </div>
            <div className="form-grid-2" style={{ marginBottom: '12px' }}>
              <div className="form-group">
                <label className="form-label">Contraction Frequency <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>({onboardingForm.persona_contraction_frequency})</span></label>
                <input type="range" min="0" max="1" step="0.1" value={onboardingForm.persona_contraction_frequency} onChange={e => setOnboardingForm({ ...onboardingForm, persona_contraction_frequency: parseFloat(e.target.value) })} style={{ width: '100%' }} />
              </div>
              <div className="form-group">
                <label className="form-label">Summary-box Label</label>
                <input type="text" className="form-control" placeholder="Key Takeaways" value={onboardingForm.persona_summary_label} onChange={e => setOnboardingForm({ ...onboardingForm, persona_summary_label: e.target.value })} />
              </div>
            </div>

            <h4 style={{ margin: '20px 0 8px', borderBottom: '1px solid var(--border-color)', paddingBottom: '4px' }}>One-time Kickoff (→ blog-cluster / blog-calendar)</h4>
            <p style={{ margin: '0 0 10px', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
              No automated worker runs these yet (unlike SEO/Ads, which have real workers behind their
              flags) — saved here so they're ready, and "Copy Kickoff Prompt" assembles a prompt to
              paste into a Claude session by hand.
            </p>
            <div className="form-grid-2" style={{ marginBottom: '12px' }}>
              <div className="form-group">
                <label className="form-label">Niche / Seed Keywords <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>— one per line</span></label>
                <textarea className="form-control" rows="2" value={onboardingForm.brand_niche_keywords} onChange={e => setOnboardingForm({ ...onboardingForm, brand_niche_keywords: e.target.value })} />
              </div>
              <div className="form-group">
                <label className="form-label">Publishing Cadence / Content Mix</label>
                <input type="text" className="form-control" placeholder="e.g. 2x/week, 70% educational / 30% promo" value={onboardingForm.brand_publishing_cadence} onChange={e => setOnboardingForm({ ...onboardingForm, brand_publishing_cadence: e.target.value })} />
              </div>
            </div>

            {/* Read by Reel Lab (Script Tracker) with the rest of onboarding. */}
            <div className="form-grid-2" style={{ marginBottom: '12px' }}>
              <div className="form-group">
                <label className="form-label">Instagram: How They Talk on Camera</label>
                <textarea className="form-control" rows="2" placeholder="e.g. Dr. Divya, calm and direct, explains with one analogy, never salesy" value={onboardingForm.ig_on_camera_style} onChange={e => setOnboardingForm({ ...onboardingForm, ig_on_camera_style: e.target.value })} />
              </div>
              <div className="form-group">
                <label className="form-label">Instagram: Phrases They Actually Say</label>
                <textarea className="form-control" rows="2" placeholder={'e.g. "Let\'s talk honestly", "Here\'s what I tell every patient"'} value={onboardingForm.ig_signature_phrases} onChange={e => setOnboardingForm({ ...onboardingForm, ig_signature_phrases: e.target.value })} />
              </div>
            </div>

            <ClientBillingCard clientId={onboardingClient.id} showToast={showToast} />

            <GoogleAccessCard basePath={`/api/clients/${onboardingClient.id}/google-access`} variant="admin" showToast={showToast} />

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '8px' }}>
              <button type="button" className="btn btn-primary" disabled={onboardingSaving} onClick={saveOnboarding}>
                {onboardingSaving ? 'Saving...' : 'Save Brand & Voice'}
              </button>
            </div>

            <ClientBlogPipelineSection client={onboardingClient} showToast={showToast} />

            <BrainEditor basePath={`/api/clients/${onboardingClient.id}/brain`} variant="admin" onboardedAt={onboardingMeta.brand_onboarded_at} showToast={showToast} />
            {onboardingClient.outbound_enabled ? (
              <OutboundSetupForm settingsPath={`/api/clients/${onboardingClient.id}/outbound/settings`}
                customersPath={`/api/clients/${onboardingClient.id}/outbound/suppression`} variant="admin" showToast={showToast} />
            ) : (
              <p style={{ margin: '12px 0', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                Switch Outbound on for this client to add its cold email setup here.
              </p>
            )}

            <div style={{ display: 'flex', gap: '12px', justifyContent: 'space-between', alignItems: 'center', marginTop: '20px' }}>
              <button type="button" className="btn btn-secondary" onClick={copyKickoffPrompt}>
                Copy Kickoff Prompt
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => setShowOnboardingModal(false)}>Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
