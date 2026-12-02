import React, { useState } from 'react';
import { Layers, CheckCircle2, Clock, Eye, Info, ArrowRight } from 'lucide-react';

const LABELS = {
  en: {
    title: 'Solventless Lamination Station',
    subtitle: 'Queue for ready-to-laminate Pass 1 (L1) and Pass 2 (L2) jobs.',
    hint: 'Select Ready Queue or Completed Runs. One job at a time with step-by-step roll scan & entry opens in the full Lamination workflow.',
    readOnly: 'Read-only access (Store view). Posting lamination runs and close confirmations are disabled for this role.',
    queueTab: 'Ready Queue',
    completedTab: 'Completed Runs',
    jobFocusTitle: 'Selected Job Workspace',
    jobFocusBody: 'Step-by-step roll intake, substrate 2/3, NCO/OH adhesive entry, and output barcode generation for this order activate in slice L-1/L-2.',
    emptyTitle: 'Lamination Module Shell Ready (Slice L-0)',
    emptyBody: 'Role access, URL routing (/lamination), SFG Store read permissions, and table access are active. Ready-to-laminate jobs and progress bars will appear here in slice L-1.',
    backToQueue: 'Back to Ready Queue',
    viewSfgStore: 'Lookup SFG Rolls',
    ordersReady: 'Orders in Queue',
  },
  hi: {
    title: 'सॉल्वेंटलेस लैमिनेशन स्टेशन',
    subtitle: 'पास 1 (L1) और पास 2 (L2) के लिए तैयार जॉब कतार।',
    hint: 'रेडी क्यू या पूर्ण रन चुनें। चरण-दर-चरण रोल स्कैन और एंट्री अगले अपडेट (L-1/L-2) में चालू होगी।',
    readOnly: 'केवल देखने की अनुमति (स्टोर व्यू)। इस भूमिका के लिए लैमिनेशन एंट्री बंद है।',
    queueTab: 'तैयार कतार',
    completedTab: 'पूर्ण रन',
    jobFocusTitle: 'चयनित जॉब वर्कस्पेस',
    jobFocusBody: 'इस ऑर्डर के लिए रोल स्कैन, सब्सट्रेट 2/3, NCO/OH एडहेसिव और आउटपुट बारकोड एंट्री स्लाइस L-1/L-2 में सक्रिय होगी।',
    emptyTitle: 'लैमिनेशन मॉड्यूल शेल तैयार है (स्लाइस L-0)',
    emptyBody: 'रोल अनुमतियां, रूटिंग (/lamination) और SFG व्यू सक्रिय हैं। तैयार जॉब कतार और प्रगति बार स्लाइस L-1 में यहां दिखेंगे।',
    backToQueue: 'तैयार कतार पर वापस जाएं',
    viewSfgStore: 'SFG रोल देखें',
    ordersReady: 'कतार में ऑर्डर',
  }
};

export default function LaminationQueue({
  currentUser,
  canEdit = false,
  section = 'queue',
  focusOrderId = '',
  onSectionChange,
  onOpenSfgStore,
}) {
  const [lang, setLang] = useState('en');
  const t = LABELS[lang] || LABELS.en;
  const activeView = section === 'completed' ? 'completed' : (section === 'job' && focusOrderId ? 'job' : 'queue');

  const switchSection = (nextSection) => {
    if (onSectionChange) onSectionChange(nextSection);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }} data-testid="lamination-queue-shell">
      {/* Top Operator Header */}
      <div
        className="glass-panel"
        style={{
          padding: '20px',
          background: 'linear-gradient(135deg, #0f766e 0%, #115e59 100%)',
          color: '#ffffff',
          borderRadius: '12px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px'
        }}
      >
        <div>
          <h2 style={{ fontSize: '1.3rem', fontWeight: '900', display: 'flex', alignItems: 'center', gap: '10px', margin: 0 }}>
            <Layers size={24} /> {t.title}
          </h2>
          <p style={{ opacity: 0.92, fontSize: '0.88rem', margin: '4px 0 0 0' }}>
            {t.subtitle}
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => setLang(prev => (prev === 'en' ? 'hi' : 'en'))}
            aria-label="Toggle English and Hindi labels"
            style={{
              minHeight: '48px',
              minWidth: '92px',
              padding: '0 14px',
              borderRadius: '10px',
              border: '1.5px solid rgba(255,255,255,0.45)',
              background: 'rgba(255,255,255,0.14)',
              color: '#ffffff',
              fontWeight: '800',
              fontSize: '0.88rem',
              cursor: 'pointer'
            }}
          >
            {lang === 'en' ? 'EN / हिं' : 'हिं / EN'}
          </button>

          {onOpenSfgStore && (
            <button
              type="button"
              onClick={onOpenSfgStore}
              style={{
                minHeight: '48px',
                padding: '0 16px',
                borderRadius: '10px',
                border: 'none',
                background: '#ffffff',
                color: '#0f766e',
                fontWeight: '800',
                fontSize: '0.88rem',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                cursor: 'pointer'
              }}
            >
              <Eye size={18} /> {t.viewSfgStore}
            </button>
          )}
        </div>
      </div>

      {/* Role-gated Store View-Only Banner */}
      {!canEdit && (
        <div
          role="status"
          data-testid="lamination-view-only-banner"
          style={{
            background: '#fffbeb',
            border: '1.5px solid #fcd34d',
            color: '#92400e',
            borderRadius: '10px',
            padding: '12px 16px',
            fontSize: '0.88rem',
            fontWeight: '700',
            display: 'flex',
            alignItems: 'center',
            gap: '10px'
          }}
        >
          <Eye size={18} />
          <span>{t.readOnly}</span>
        </div>
      )}

      {/* Short In-App Hint */}
      <div
        style={{
          background: '#f0fdfa',
          border: '1px solid #99f6e4',
          color: '#115e59',
          borderRadius: '10px',
          padding: '10px 14px',
          fontSize: '0.84rem',
          display: 'flex',
          alignItems: 'center',
          gap: '8px'
        }}
      >
        <Info size={17} style={{ flexShrink: 0 }} />
        <span>{t.hint}</span>
      </div>

      {/* Big Touch-Target Tabs */}
      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={() => switchSection('queue')}
          style={{
            minHeight: '48px',
            padding: '0 18px',
            borderRadius: '10px',
            border: activeView === 'queue' ? '2px solid #0f766e' : '1.5px solid #cbd5e1',
            background: activeView === 'queue' ? '#0f766e' : '#ffffff',
            color: activeView === 'queue' ? '#ffffff' : '#0f172a',
            fontWeight: '800',
            fontSize: '0.9rem',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            cursor: 'pointer'
          }}
        >
          <Clock size={18} /> {t.queueTab}
        </button>

        <button
          type="button"
          onClick={() => switchSection('completed')}
          style={{
            minHeight: '48px',
            padding: '0 18px',
            borderRadius: '10px',
            border: activeView === 'completed' ? '2px solid #0f766e' : '1.5px solid #cbd5e1',
            background: activeView === 'completed' ? '#0f766e' : '#ffffff',
            color: activeView === 'completed' ? '#ffffff' : '#0f172a',
            fontWeight: '800',
            fontSize: '0.9rem',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            cursor: 'pointer'
          }}
        >
          <CheckCircle2 size={18} /> {t.completedTab}
        </button>
      </div>

      {/* Main Content Shell */}
      {activeView === 'job' ? (
        <div className="glass-panel" style={{ padding: '24px', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: '800', color: '#0f172a' }}>
            {t.jobFocusTitle}: <span style={{ color: '#0f766e', fontFamily: 'monospace' }}>{focusOrderId}</span>
          </h3>
          <p style={{ margin: 0, color: '#475569', fontSize: '0.92rem' }}>{t.jobFocusBody}</p>
          <div>
            <button
              type="button"
              className="btn-primary"
              onClick={() => switchSection('queue')}
              style={{ minHeight: '48px', padding: '0 20px', fontWeight: '800', display: 'inline-flex', alignItems: 'center', gap: '8px' }}
            >
              <ArrowRight size={18} style={{ transform: 'rotate(180deg)' }} /> {t.backToQueue}
            </button>
          </div>
        </div>
      ) : (
        <div className="glass-panel" style={{ padding: '28px', textAlign: 'center', borderRadius: '12px' }}>
          <Layers size={40} style={{ color: '#0f766e', marginBottom: '10px' }} />
          <h3 style={{ margin: '0 0 8px 0', fontSize: '1.1rem', fontWeight: '800', color: '#0f172a' }}>
            {t.emptyTitle}
          </h3>
          <p style={{ margin: '0 auto 12px auto', maxWidth: '580px', color: '#475569', fontSize: '0.9rem' }}>
            {t.emptyBody}
          </p>
          <div style={{ fontSize: '0.82rem', fontWeight: '700', color: '#0f766e' }}>
            {`0 ${t.ordersReady}`} {currentUser?.name ? `• ${currentUser.name}` : ''}
          </div>
        </div>
      )}
    </div>
  );
}
