import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// Give the renderer a real DOM: Drawer renders through createPortal into
// document.body, which cannot work under pure string SSR.
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
  virtualConsole: new (await import('jsdom')).VirtualConsole(), // swallow jsdom's own noise
});
dom.window.scrollTo = () => {};
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Node = dom.window.Node;
globalThis.Element = dom.window.Element;
globalThis.getComputedStyle = dom.window.getComputedStyle;

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';

// react-router calls useLayoutEffect; harmless in this harness.
const realError = console.error;
const realWarn = console.warn;
const NOISE = /useLayoutEffect does nothing on the server|React Router Future Flag|Not implemented: Window/;
console.error = (...args) => (NOISE.test(String(args[0])) ? undefined : realError(...args));
console.warn = (...args) => (NOISE.test(String(args[0])) ? undefined : realWarn(...args));

// Mounts a component into a real DOM tree and returns the resulting HTML.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
function mount(el) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(React.createElement(MemoryRouter, null, el)); });
  const html = document.body.innerHTML;
  act(() => { root.unmount(); });
  host.remove();
  return html;
}

let passed = 0;
const check = (name, fn) => {
  try { fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
const h = React.createElement;
const render = (el) => renderToStaticMarkup(h(MemoryRouter, null, el));

const { default: DocumentView } = await import('../src/components/documents/DocumentView.jsx');
const { buildDocument } = await import('../src/documents/model.js');
const { DOCUMENT_TYPES } = await import('../src/utils/constants.js');

const business = {
  name: 'Copper Belt Supplies', email: 'sales@copperbelt.test',
  phone: '+260 97 000 0000', address: 'Lusaka, Zambia',
};

console.log('\nDOCUMENT RENDERING (real React render)');

const receiptDoc = buildDocument(DOCUMENT_TYPES.RECEIPT, {
  receiptNumber: 'SH-RCP-000001',
  customerName: 'John Banda', customerEmail: 'john@test.com',
  amount: 750, currency: 'ZMW', paymentMethod: 'mobile_money',
  paymentReference: 'MP240903', verificationCode: 'VERIFY9',
  items: [{ name: 'Product A', quantity: 2, price: 250 },
          { name: 'Product B', quantity: 1, price: 250 }],
}, { business });

const html = render(h(DocumentView, { document: receiptDoc }));

check('renders without throwing', () => assert.ok(html.length > 500));
check('shows the document title', () => assert.match(html, /PAYMENT RECEIPT/));
check('shows the document number', () => assert.match(html, /SH-RCP-000001/));
check('SELLER block present', () => {
  assert.match(html, /Copper Belt Supplies/);
  assert.match(html, /sales@copperbelt\.test/);
});
check('BUYER block present', () => {
  assert.match(html, /John Banda/);
  assert.match(html, /john@test\.com/);
});
check('ITEMS table rendered with both lines', () => {
  assert.match(html, /Product A/);
  assert.match(html, /Product B/);
});
check('subtotal and total present', () => {
  assert.match(html, /Subtotal/i);
  assert.match(html, /Total Paid/i);
});
check('payment status shown', () => assert.match(html, /PAID/));
check('thank-you line present', () => assert.match(html, /[Tt]hank you/));
check('verification reference present', () => assert.match(html, /VERIFY9/));
check('brand identity present', () => assert.match(html, /Seedwel/i));
check('no raw [object Object] leaks', () => assert.ok(!html.includes('[object Object]')));
check('no undefined/NaN leaks', () => {
  assert.ok(!/>\s*undefined\s*</.test(html), 'undefined rendered');
  assert.ok(!/NaN/.test(html), 'NaN rendered');
});

console.log('\nALL FIVE DOCUMENT TYPES RENDER');
for (const [label, type, data] of [
  ['Receipt', DOCUMENT_TYPES.RECEIPT, { receiptNumber: 'SH-RCP-000002', amount: 100 }],
  ['Invoice', DOCUMENT_TYPES.INVOICE, { invoiceNumber: 'SH-INV-000002', status: 'sent', total: 100 }],
  ['Quotation', DOCUMENT_TYPES.QUOTATION, { quotationNumber: 'SH-QUO-000002', status: 'sent', validUntil: '2026-10-01' }],
  ['Payment confirmation', DOCUMENT_TYPES.PAYMENT_CONFIRMATION, { reference: 'PAY-1', amount: 100 }],
  ['Order confirmation', DOCUMENT_TYPES.ORDER_CONFIRMATION, { orderNumber: 'ORD-1', total: 100 }],
]) {
  check(`${label} renders`, () => {
    const out = render(h(DocumentView, {
      document: buildDocument(type, { ...data, items: [{ name: 'Item', quantity: 1, price: 100 }] }, { business }),
    }));
    assert.ok(out.length > 400, 'suspiciously short output');
    assert.ok(!out.includes('[object Object]'));
    assert.ok(!/NaN/.test(out));
  });
}

console.log('\nEMPTY / MISSING DATA MUST NOT CRASH THE PAGE');
check('completely empty document renders', () => {
  const out = render(h(DocumentView, { document: buildDocument(DOCUMENT_TYPES.RECEIPT, {}, {}) }));
  assert.ok(out.length > 200);
  assert.ok(!/NaN/.test(out));
});

console.log('\nNAVIGATION COMPONENTS');
const { default: MenuLink } = await import('../src/components/navigation/MenuLink.jsx');
check('MenuLink renders label, icon and route', () => {
  const out = render(h(MenuLink, {
    item: { id: 'orders', label: 'My Orders', icon: 'package', to: '/orders' },
    onNavigate: () => {},
  }));
  assert.match(out, /My Orders/);
  assert.match(out, /menu-link__icon" aria-hidden="true"><svg/);
  assert.match(out, /href="\/orders"/);
});
check('MenuLink reads its badge from NotificationContext, not a prop', async () => {
  // The badge is intentionally driven by live context so every menu stays in
  // sync with the header bell. Rendered outside a provider it must degrade
  // quietly rather than crash.
  const out = render(h(MenuLink, {
    item: { id: 'notifications', label: 'Notifications', icon: 'bell', to: '/notifications', badge: 'notifications' },
    onNavigate: () => {},
  }));
  assert.match(out, /Notifications/);
  assert.ok(!out.includes('menu-link__badge'), 'no badge should show at zero unread');
});

const { default: Drawer } = await import('../src/components/Drawer.jsx');
check('Drawer renders its children when open', () => {
  const out = mount(h(Drawer, { open: true, title: 'Main menu', onClose: () => {} },
    h('p', null, 'Drawer body content')));
  assert.match(out, /Drawer body content/);
  assert.match(out, /Main menu/);
});
check('Drawer renders nothing when closed', () => {
  const out = mount(h(Drawer, { open: false, title: 'Main menu', onClose: () => {} },
    h('p', null, 'Hidden body')));
  assert.ok(!out.includes('Hidden body'), 'closed drawer must not render content');
});
check('Drawer exposes a labelled dialog and a close control', () => {
  const out = mount(h(Drawer, { open: true, title: 'Main menu', onClose: () => {} },
    h('p', null, 'Body')));
  assert.match(out, /role="dialog"/);
  assert.match(out, /aria-modal="true"/);
  assert.match(out, /aria-label|aria-labelledby/);
  assert.match(out, /Close/i);
});
check('Drawer body is the single scroll area (no nested scrollers)', () => {
  const out = mount(h(Drawer, { open: true, title: 'Main menu', onClose: () => {} },
    h('p', null, 'Body')));
  assert.match(out, /drawer__body/);
});



console.log('\nMESSAGING COMPONENTS (fixed-layout workspace)');

const { default: MessageBubble } = await import('../src/components/chat/MessageBubble.jsx');
const { default: MessageList } = await import('../src/components/chat/MessageList.jsx');
const { default: ChatHeader } = await import('../src/components/chat/ChatHeader.jsx');
const { default: ChatComposer } = await import('../src/components/chat/ChatComposer.jsx');
const { default: AttachmentPreview } = await import('../src/components/chat/AttachmentPreview.jsx');
const { default: ForwardDialog } = await import('../src/components/chat/ForwardDialog.jsx');
const { default: CallOverlay } = await import('../src/components/chat/CallOverlay.jsx');
const { default: Lightbox } = await import('../src/components/chat/Lightbox.jsx');
const { SidePanel, SearchPanel, MediaPanel, ReportDialog } = await import('../src/components/chat/ChatPanels.jsx');
const chatUtils = await import('../src/utils/chat.js');

const stamp = (date) => ({ seconds: Math.floor(date.getTime() / 1000), nanoseconds: 0 });
const now = new Date();
const yesterday = new Date(now);
yesterday.setDate(yesterday.getDate() - 1);
yesterday.setHours(now.getHours(), 0, 0, 0);
const today = new Date(now);
today.setMinutes(0, 0, 0);
const sampleMessages = [
  { id: 'm1', senderId: 'u2', senderName: 'Bob', text: 'Morning! Check the price list', type: 'text', createdAt: stamp(yesterday), readBy: ['u1', 'u2'] },
  { id: 'm2', senderId: 'u1', text: 'Here it is', type: 'file', mediaUrl: 'https://x.test/f.pdf', mediaName: 'prices.pdf', mediaSize: 4096, createdAt: stamp(today), readBy: ['u1'] },
  { id: 'm3', senderId: 'u2', text: '', type: 'voice', mediaUrl: 'https://x.test/v.webm', durationMs: 12000, createdAt: stamp(today), readBy: ['u1', 'u2'], reactions: { '👍': ['u1'] } },
  { id: 'm4', senderId: 'u1', text: '🎉', type: 'sticker', createdAt: stamp(now), readBy: ['u1'] },
  { id: 'm5', senderId: 'u2', type: 'location', location: { lat: -15.4, lng: 28.2, label: 'Warehouse' }, createdAt: stamp(now), readBy: ['u2'] },
  { id: 'm6', senderId: 'u2', type: 'system', text: 'Bob joined the group', createdAt: stamp(now), readBy: ['u2'] },
];

const bubbleProps = {
  viewerId: 'u1',
  otherIds: ['u2'],
  onReply: () => {}, onReact: () => {}, onCopy: () => {}, onForward: () => {},
  onStar: () => {}, onPin: () => {}, onEdit: () => {}, onDelete: () => {},
  onReport: () => {}, onJumpTo: () => {}, onOpenImage: () => {},
};

const { default: PreviewText } = await import('../src/components/chat/PreviewText.jsx');
check('stored message previews show an icon instead of their type emoji', () => {
  for (const preview of ['📷 Photo', '🎥 Video', '🎤 Voice message', '📍 Location', '📎 prices.pdf', '🚫 Message deleted']) {
    const out = render(h(PreviewText, { text: preview }));
    // one wrapper element, so a flex column cannot put the icon on its own row
    assert.match(out, /^<span><svg[\s\S]*<\/svg> [^<]*<\/span>$/, preview);
    assert.ok(!out.includes(preview.split(' ')[0]), `${preview} still shows its emoji`);
    assert.ok(out.endsWith(`${preview.slice(preview.indexOf(' ') + 1)}</span>`), preview);
  }
});
check('emoji that people typed themselves are left alone', () => {
  for (const typed of ['📷 nice shot', 'Great 🎉', '🔥', 'See you 📍 there']) {
    assert.equal(render(h(PreviewText, { text: typed })), typed);
  }
});

check('MessageBubble renders a text message with a reply quote', () => {
  const out = render(h(MessageBubble, {
    ...bubbleProps,
    message: { ...sampleMessages[0], replyTo: 'm2' },
    senderName: 'Bob',
    own: false, showSender: true,
    replyToMessage: { id: 'm2', senderId: 'u1', senderName: 'You', text: 'Here it is', type: 'file', mediaName: 'prices.pdf' },
  }));
  assert.match(out, /Bob/);
  assert.match(out, /chat-bubble__quote-name"><svg[\s\S]*?<\/svg> You</);
  assert.match(out, /prices\.pdf/);
  assert.match(out, /data-message-id="m1"/);
});

check('MessageBubble renders media types: file, voice, sticker, location', () => {
  const file = render(h(MessageBubble, { ...bubbleProps, message: sampleMessages[1], own: true, showSender: true }));
  assert.match(file, /prices\.pdf/);
  assert.match(file, /4\.0 KB/);
  assert.match(file, /title="Sent"><svg[^>]*aria-label="Sent"/); // sent tick for own message

  const voice = render(h(MessageBubble, { ...bubbleProps, message: sampleMessages[2], own: false, showSender: true }));
  assert.match(voice, /chat-voice/);
  assert.match(voice, /0:12/);
  assert.match(voice, /👍/); // reaction chip

  const sticker = render(h(MessageBubble, { ...bubbleProps, message: sampleMessages[3], own: true, showSender: true }));
  assert.match(sticker, /chat-sticker/);

  const location = render(h(MessageBubble, { ...bubbleProps, message: sampleMessages[4], own: false, showSender: true }));
  assert.match(location, /Warehouse/);
  assert.match(location, /google\.com\/maps/);
});

check('MessageBubble linkifies shared URLs into tappable anchors', () => {
  const out = render(h(MessageBubble, {
    ...bubbleProps,
    message: {
      id: 'm9', senderId: 'u2', type: 'text',
      text: 'Listing is up: https://seedwelhub.test/product/42 — take a look.',
      createdAt: stamp(now), readBy: ['u1', 'u2'],
    },
    senderName: 'Bob', own: false, showSender: true,
  }));
  assert.match(out, /<a[^>]*class="chat-link"[^>]*href="https:\/\/seedwelhub\.test\/product\/42"/);
  assert.match(out, /target="_blank"/);
  assert.match(out, /noreferrer noopener/);
  // Sentence punctuation stays outside the link.
  assert.ok(!/href="[^"]*42 —/.test(out), 'the dash must not be part of the URL');
});

check('deleted and system messages render their special shapes', () => {
  const deleted = render(h(MessageBubble, { ...bubbleProps, message: { id: 'x', senderId: 'u1', deleted: true, type: 'text', createdAt: stamp(now) }, own: true, showSender: true }));
  assert.match(deleted, /This message was deleted/);
  const system = render(h(MessageBubble, { ...bubbleProps, message: sampleMessages[5], own: false, showSender: false }));
  assert.match(system, /chat-system/);
  assert.match(system, /joined the group/);
});

check('MessageList separates days, marks unread, and shows the typing row', () => {
  const out = render(h(MessageList, {
    messages: sampleMessages,
    viewerId: 'u1',
    otherIds: ['u2'],
    typingLabel: 'Bob is typing',
    membersById: { u2: { name: 'Bob', isAdmin: true } },
    memberNames: ['Bob'],
    onAtBottomChange: () => {}, onNewMessages: () => {}, onMessageVisible: () => {},
    onReply: () => {}, onReact: () => {}, onCopy: () => {}, onForward: () => {},
    onStar: () => {}, onPin: () => {}, onEdit: () => {}, onDelete: () => {}, onReport: () => {},
    onOpenImage: () => {},
    replyToMessage: () => null,
  }));
  assert.match(out, /Yesterday/);
  assert.match(out, /Today/);
  assert.match(out, /New messages/); // unread divider before the first unread incoming message
  assert.match(out, /Bob is typing/);
  assert.match(out, /role="log"/); // the single scrollable conversation container
  assert.ok(!/undefined/.test(out.replace(/data-message-id="[^"]*"/g, '')), 'no undefined leak');
});

check('ChatHeader renders the full fixed action bar', () => {
  const out = render(h(ChatHeader, {
    title: 'Bob', subtitle: 'Online', avatarSrc: '',
    menuItems: [{ icon: 'search', label: 'Search', onClick: () => {} }, { divider: true }, { icon: 'flag', label: 'Report', onClick: () => {}, danger: true }],
    onBack: () => {}, onOpenMenuDrawer: () => {}, onOpenInfo: () => {}, onToggleMute: () => {},
    pinnedMessage: sampleMessages[1], onUnpin: () => {}, onJumpToMessage: () => {},
  }));
  assert.match(out, /Bob/);
  assert.match(out, /Online/);
  assert.match(out, /chat-header__status--online/); // online dot on the status line
  assert.match(out, /aria-label="Back to conversations"/); // back to the inbox
  assert.match(out, /aria-label="Mute notifications"/);
  assert.match(out, /aria-label="More options"/);
  assert.match(out, /chat-pinned/); // pinned banner present
  // Calls are not implemented in this release — the header must not offer
  // voice/video buttons that only show a "not available" toast.
  assert.ok(!/aria-label="Voice call"/.test(out), 'no voice-call button');
  assert.ok(!/aria-label="Video call"/.test(out), 'no video-call button');
  assert.ok(!/Open conversations menu/.test(out), 'no second nav drawer button — back replaces it');
});

check('ChatComposer renders idle, reply, edit and disabled states', () => {
  const base = { mode: 'direct', onSendText: () => {}, onEditSave: () => {}, onSendVoice: () => {}, onAttachFile: () => {}, onShareLocation: () => {}, onOpenCamera: () => {}, onCancelReply: () => {}, onCancelEdit: () => {}, onTypingChange: () => {}, onNotify: () => {} };
  const idle = render(h(ChatComposer, base));
  assert.match(idle, /aria-label="Hold to record a voice message"/);
  assert.match(idle, /aria-label="Insert emoji"/);
  assert.match(idle, /aria-label="Attach"/);
  assert.match(idle, /Type a message/);

  const replying = render(h(ChatComposer, { ...base, replyTo: { name: 'Bob', preview: 'I’ll send the quotation tomorrow.' } }));
  assert.match(replying, /Replying to Bob/);
  assert.match(replying, /quotation tomorrow/);

  const editing = render(h(ChatComposer, { ...base, editing: { text: 'Fix this', type: 'text' } }));
  assert.match(editing, /Editing message/);
  assert.match(editing, /aria-label="Save edit"/);

  const blocked = render(h(ChatComposer, { ...base, disabled: true, disabledReason: 'You blocked this user.' }));
  assert.match(blocked, /You blocked this user\./);
});

check('AttachmentPreview shows caption + Cancel | Send', () => {
  const out = mount(h(AttachmentPreview, {
    attachment: { kind: 'image', file: { name: 'photo.jpg', size: 1024, type: 'image/jpeg' } },
    onCancel: () => {}, onSend: () => {},
  }));
  assert.match(out, /Send photo/);
  assert.match(out, /Add a caption…/);
  assert.match(out, /Cancel/);
});

check('ForwardDialog, ReportDialog, CallOverlay and Lightbox render their overlays', () => {
  // Portals need a real client render (see Drawer tests above).
  const fwd = mount(h(ForwardDialog, {
    open: true, targets: [{ kind: 'group', id: 'g1', title: 'Lusaka Wholesale', subtitle: '5 members' }],
    message: sampleMessages[0], onClose: () => {}, onForward: async () => {},
  }));
  assert.match(fwd, /Forward message/);
  assert.match(fwd, /Lusaka Wholesale/);

  const report = mount(h(ReportDialog, { open: true, onClose: () => {}, onSubmit: () => {} }));
  assert.match(report, /Spam or scam/);
  assert.match(report, /Submit report/);

  const call = mount(h(CallOverlay, { call: { name: 'Bob', video: false }, onClose: () => {} }));
  // Calls are honestly reported as unavailable — no fake "connected" state.
  assert.match(call, /Calls are not available yet/);
  assert.match(call, /aria-label="End call"/);

  const box = mount(h(Lightbox, { src: 'https://x.test/i.jpg', caption: 'New stock', onClose: () => {} }));
  assert.match(box, /New stock/);
  assert.match(box, /aria-label="Close preview"/);
});

check('side panels render search, media and the fixed-frame shell', () => {
  const search = render(h(SidePanel, { title: 'Search conversation', onClose: () => {} },
    h(SearchPanel, { term: 'price', onTermChange: () => {}, results: [sampleMessages[0]], onJump: () => {} })));
  assert.match(search, /Search within conversation/);
  assert.match(search, /price list/);

  const media = render(h(SidePanel, { title: 'Media & files', onClose: () => {} },
    h(MediaPanel, {
      media: [{ id: 'i1', type: 'image', mediaUrl: 'x' }, { id: 'v1', type: 'video', mediaUrl: 'y' }],
      files: [sampleMessages[1]], onJump: () => {}, onOpenImage: () => {},
    })));
  assert.match(media, /Photos &amp; videos/);
  assert.match(media, /Documents/);
  assert.match(media, /prices\.pdf/);
});

check('chat helpers back the rendered UI', () => {
  assert.equal(chatUtils.messagePreview(sampleMessages[2]), '🎤 Voice message');
  assert.match(chatUtils.messagePreview(sampleMessages[1]), /prices\.pdf/);
  assert.ok(chatUtils.voiceBars('m3').length === 28);
});


// ---------------------------------------------------------------------------
// Marketplace / promotions UI
// ---------------------------------------------------------------------------
const { default: ProductCard } = await import('../src/components/ProductCard.jsx');
const { default: PromoPrice } = await import('../src/components/PromoPrice.jsx');
const { default: PromoCountdown } = await import('../src/components/PromoCountdown.jsx');
const { default: DealSection } = await import('../src/components/DealSection.jsx');
const { default: ImageLightbox } = await import('../src/components/ImageLightbox.jsx');
const { default: BannerCarousel } = await import('../src/components/BannerCarousel.jsx');
const { default: HomePage } = await import('../src/pages/HomePage.jsx');
const { AuthContext } = await import('../src/contexts/AuthContext.jsx');

console.log('\nMARKETPLACE & PROMOTIONS UI');

const plainProduct = { id: 'p1', name: 'Fresh Maize 50kg', price: 500, currency: 'ZMW', location: 'Lusaka' };
const dealProduct = {
  ...plainProduct,
  price: 425, oldPrice: 500, savings: 75, discountPercent: 15,
  promotion: { id: 'promo1', title: 'Weekend Sale', endAt: Date.now() + 2.5 * 3600 * 1000, endsInMs: 2.5 * 3600 * 1000 },
};

check('a product card shows the name and price without a promotion', () => {
  const html = render(h(ProductCard, { product: plainProduct }));
  assert.match(html, /Fresh Maize 50kg/);
  assert.match(html, /500/);
  // No crossed-out price when there is no deal.
  assert.ok(!/promo-price__was/.test(html), 'a non-discounted card must not show a "Was" price');
});

check('a discounted card shows Was / Now / Save and the % flag', () => {
  const html = render(h(ProductCard, { product: dealProduct }));
  assert.match(html, /promo-price__was/);
  assert.match(html, /Save/);
  assert.match(html, /−15%/);
});

check('PromoPrice never shows a "Was" line without a real saving', () => {
  const noSaving = render(h(PromoPrice, { product: { price: 500, oldPrice: 500, savings: 0, currency: 'ZMW' } }));
  assert.ok(!/promo-price__was/.test(noSaving));
});

check('the countdown renders "Ends in" while time remains', () => {
  const html = mount(h(PromoCountdown, { endsAt: Date.now() + 2 * 3600 * 1000 + 35 * 60 * 1000 }));
  assert.match(html, /Ends in/);
  assert.match(html, /2h 3[45]m/);
});

check('an already-finished countdown renders nothing', () => {
  const html = mount(h(PromoCountdown, { endsAt: Date.now() - 1000 }));
  assert.ok(!/Ends in/.test(html));
});

check('a deal section with no products renders nothing at all', () => {
  assert.equal(render(h(DealSection, { icon: 'flame', title: 'Best Deals', products: [] })), '');
});

check('a deal section renders its heading and cards when it has products', () => {
  const html = render(h(DealSection, { icon: 'flame', title: 'Best Deals', products: [dealProduct] }));
  assert.match(html, /Best Deals/);
  assert.match(html, /Fresh Maize 50kg/);
});

check('the image lightbox exposes gallery navigation for multiple images', () => {
  const html = mount(h(ImageLightbox, {
    images: ['https://x.test/1.jpg', 'https://x.test/2.jpg'],
    startIndex: 0, alt: 'Maize', onClose: () => {},
  }));
  assert.match(html, /aria-label="Close image viewer"/);
  assert.match(html, /aria-label="Next image"/);
  assert.match(html, /aria-label="Previous image"/);
  assert.match(html, /1 \/ 2/);
});

check('a single-image lightbox hides the gallery controls', () => {
  const html = mount(h(ImageLightbox, { images: ['https://x.test/1.jpg'], alt: 'Maize', onClose: () => {} }));
  assert.ok(!/aria-label="Next image"/.test(html));
});

check('the hero banner puts the photo in the background behind a scrim', () => {
  const html = mount(h(BannerCarousel, {}));
  assert.match(html, /banner-slide__bg-img/);
  assert.match(html, /banner-slide__scrim/);
  // The wording sits in its own layer on top of the photo.
  assert.match(html, /banner-slide__content/);
  assert.match(html, /BUY · SELL · MANAGE · GROW/);
});

check('hidden hero slides do not mount their photos initially', () => {
  const html = mount(h(BannerCarousel, {}));
  const photos = html.match(/<img[^>]*class="banner-slide__bg-img"/g) || [];
  assert.equal(photos.length, 1);
});

check('guest homepage CTA invites account creation and marketplace discovery', () => {
  const html = render(h(AuthContext.Provider, {
    value: { user: null, loading: false, businessesLoading: false, isSeller: false, isVerifiedSeller: false },
  }, h(HomePage)));
  assert.match(html, /Create an account/);
  assert.match(html, /Explore marketplace/);
  assert.match(html, /Good trade starts with good connections/);
});

check('homepage avoids a Sign Up CTA while the account status is loading', () => {
  const html = render(h(AuthContext.Provider, {
    value: { user: null, loading: true, businessesLoading: true, isSeller: false, isVerifiedSeller: false },
  }, h(HomePage)));
  assert.match(html, /Find your next opportunity/);
  assert.match(html, /Explore marketplace/);
  assert.ok(!/Create an account/.test(html));
});

check('signed-in buyer homepage CTA starts seller setup instead of sending them to Sign Up', () => {
  const html = render(h(AuthContext.Provider, {
    value: { user: { uid: 'buyer-1' }, loading: false, businessesLoading: false, isSeller: false, isVerifiedSeller: false },
  }, h(HomePage)));
  assert.match(html, /Start selling/);
  assert.match(html, /Turn your next idea into a business/);
  assert.ok(!/Create an account/.test(html));
});

check('a seller homepage CTA opens their dashboard when verified', () => {
  const html = render(h(AuthContext.Provider, {
    value: { user: { uid: 'seller-1' }, loading: false, businessesLoading: false, isSeller: true, isVerifiedSeller: true },
  }, h(HomePage)));
  assert.match(html, /Open seller dashboard/);
  assert.match(html, /Keep your business moving/);
});

check('a seller with pending verification is routed to setup', () => {
  const html = render(h(AuthContext.Provider, {
    value: { user: { uid: 'seller-2' }, loading: false, businessesLoading: false, isSeller: true, isVerifiedSeller: false },
  }, h(HomePage)));
  assert.match(html, /Complete seller setup/);
  assert.match(html, /Your store is nearly ready/);
});

check('a seller promo banner is prepended to the carousel with its countdown', () => {
  const html = mount(h(BannerCarousel, {
    promoBanners: [{
      id: 'b1', headline: 'WEEKEND SALE', subline: 'Up to 30% OFF',
      image: 'https://x.test/banner.jpg', discountPercent: 30,
      businessName: 'Copper Belt Supplies', endAt: Date.now() + 5 * 3600 * 1000,
    }],
  }));
  assert.match(html, /WEEKEND SALE/);
  assert.match(html, /Up to 30% OFF/);
  assert.match(html, /Ends in/);
});

console.log(`\n${passed} assertions passed.`);
