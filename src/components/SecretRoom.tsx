import React, { useEffect, useMemo, useRef, useState } from 'react';
import { decryptMessage, encryptMessage } from '../lib/crypto';
import { supabase } from '../lib/supabase';

export interface ChatMessage {
  id: string | number;
  room: string;
  sender: string;
  text: string;
  created_at: string;
  client_id?: string | null;
  reply_to_id?: string | number | null;
  reply_to_sender?: string | null;
  reply_to_text?: string | null;
  is_pinned?: boolean | null;
}

interface ReplyTarget {
  id: string;
  sender: string;
  text: string;
}

const MESSAGE_SELECT_COLUMNS =
  'id, room, sender, text, created_at, client_id, reply_to_id, reply_to_sender, reply_to_text, is_pinned';

async function decodeChatMessage(row: ChatMessage): Promise<ChatMessage> {
  const [decryptedText, decryptedReplyText] = await Promise.all([
    decryptMessage(row.text),
    typeof row.reply_to_text === 'string' && row.reply_to_text.length > 0
      ? decryptMessage(row.reply_to_text)
      : Promise.resolve(row.reply_to_text ?? null),
  ]);
  return {
    ...row,
    text: decryptedText,
    reply_to_text: decryptedReplyText,
    is_pinned: Boolean(row.is_pinned),
  };
}

interface MessageRead {
  message_id: string;
  room: string;
  reader: string;
  seen_at: string;
  client_id?: string | null;
}

interface RoomMember {
  id?: number;
  room: string;
  member_name: string;
  color_id: string;
  updated_at: string;
  client_id?: string | null;
}

interface SecretRoomProps {
  room?: string;
  onBackToCalc: () => void;
}

const DISPLAY_NAME_STORAGE_KEY = 'virucs_calc_display_name_v1';
const LAST_READ_TS_STORAGE_KEY = 'virucs_calc_last_read_ts_v1';
const NOTIFY_ENABLED_STORAGE_KEY = 'virucs_calc_notify_enabled_v1';
const CLIENT_ID_STORAGE_KEY = 'virucs_calc_client_id_v1';
const ADMIN_CLIENT_STORAGE_KEY = 'virucs_calc_admin_client_v1';
const DEFAULT_ROOM_ID = import.meta.env.VITE_SECRET_ROOM?.trim() || 'demo-room';
const ADMIN_USERNAME =
  (import.meta.env.VITE_ADMIN_USERNAME ?? 'admin').trim().toLowerCase() || 'admin';
const PAGE_SIZE = 10;
const MAX_STORED_MESSAGES = 200;

function countUnpinnedMessages(list: ChatMessage[]): number {
  let count = 0;
  for (const msg of list) {
    if (!msg.is_pinned) count += 1;
  }
  return count;
}

function sortMessagesChronologically(list: ChatMessage[]): ChatMessage[] {
  return [...list].sort((a, b) => {
    const ta = new Date(a.created_at).getTime();
    const tb = new Date(b.created_at).getTime();
    if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) {
      return ta - tb;
    }
    return String(a.id).localeCompare(String(b.id));
  });
}

function capLatestMessages(list: ChatMessage[]): ChatMessage[] {
  const deduped = new Map<string, ChatMessage>();
  for (const item of list) {
    deduped.set(String(item.id), item);
  }
  const chronological = sortMessagesChronologically(Array.from(deduped.values()));
  const unpinned = chronological.filter((msg) => !msg.is_pinned);
  if (unpinned.length <= MAX_STORED_MESSAGES) {
    return chronological;
  }
  const dropCount = unpinned.length - MAX_STORED_MESSAGES;
  const droppedIds = new Set(
    unpinned.slice(0, dropCount).map((msg) => String(msg.id))
  );
  return chronological.filter(
    (msg) => Boolean(msg.is_pinned) || !droppedIds.has(String(msg.id))
  );
}

const ROOM_COLORS = [
  { id: 'emerald', label: 'Emerald', hex: '#10B981' },
  { id: 'sky', label: 'Sky', hex: '#38BDF8' },
  { id: 'amber', label: 'Amber', hex: '#F59E0B' },
  { id: 'violet', label: 'Violet', hex: '#A78BFA' },
  { id: 'coral', label: 'Coral', hex: '#FB7185' },
] as const;

const FALLBACK_AVATAR_HEX = '#3F2A68';

function loadSavedName(): string {
  try {
    return localStorage.getItem(DISPLAY_NAME_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function loadLastReadTs(): string | null {
  try {
    const raw = localStorage.getItem(LAST_READ_TS_STORAGE_KEY);
    return raw && raw.trim() ? raw : null;
  } catch {
    return null;
  }
}

function loadNotifyEnabled(): boolean {
  try {
    return localStorage.getItem(NOTIFY_ENABLED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function generateClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `vc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function loadOrCreateClientId(): string {
  try {
    const existing = localStorage.getItem(CLIENT_ID_STORAGE_KEY);
    if (existing && existing.trim()) {
      return existing.trim();
    }
    const created = generateClientId();
    localStorage.setItem(CLIENT_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return generateClientId();
  }
}

function normalizeClientId(id: string | null | undefined): string | null {
  if (typeof id !== 'string') return null;
  const trimmed = id.trim();
  return trimmed ? trimmed : null;
}

function loadPersistedAdminStatus(clientId: string): boolean {
  try {
    const raw = localStorage.getItem(ADMIN_CLIENT_STORAGE_KEY);
    if (!raw) return false;
    return raw.trim() === clientId;
  } catch {
    return false;
  }
}

function persistAdminStatus(clientId: string, granted: boolean): void {
  try {
    if (granted) {
      localStorage.setItem(ADMIN_CLIENT_STORAGE_KEY, clientId);
    } else {
      localStorage.removeItem(ADMIN_CLIENT_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

function urlBase64ToUint8Array(key: string): Uint8Array<ArrayBuffer> {
  const trimmed = String(key ?? '').trim();
  if (!trimmed) {
    throw new Error('VAPID public key is empty.');
  }
  const padding = '='.repeat((4 - (trimmed.length % 4)) % 4);
  const base64 = trimmed.replace(/-/g, '+').replace(/_/g, '/') + padding;
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  const isUint8Array = outputArray instanceof Uint8Array;
  const byteLength = outputArray.byteLength;
  const firstByte = byteLength > 0 ? outputArray[0] : undefined;
  if (!isUint8Array || byteLength !== 65 || firstByte !== 4) {
    const firstByteHex =
      typeof firstByte === 'number'
        ? `0x${firstByte.toString(16).padStart(2, '0')}`
        : 'none';
    throw new Error(
      `Invalid VAPID public key: isUint8Array=${isUint8Array}, byteLength=${byteLength}, firstByte=${String(firstByte)} (${firstByteHex}); expected Uint8Array of 65 bytes starting with 4 (0x04).`
    );
  }
  return outputArray;
}

function applicationServerKeysMatch(
  existingKey: ArrayBuffer | null | undefined,
  expectedKey: Uint8Array
): boolean {
  if (!existingKey) return false;
  const existingBytes = new Uint8Array(existingKey);
  if (existingBytes.byteLength !== expectedKey.byteLength) return false;
  for (let i = 0; i < expectedKey.byteLength; i++) {
    if (existingBytes[i] !== expectedKey[i]) return false;
  }
  return true;
}

function formatMessageTime(iso: string): string {
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function formatSeenTime(iso: string): string {
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return '';
  }
}

function normalizeMessageRead(row: {
  message_id: string | number;
  room: string;
  reader: string;
  seen_at: string;
  client_id?: string | null;
}): MessageRead {
  return {
    message_id: String(row.message_id),
    room: String(row.room),
    reader: String(row.reader),
    seen_at: String(row.seen_at),
    client_id: normalizeClientId(row.client_id),
  };
}

function upsertReadInList(prev: MessageRead[], nextRead: MessageRead): MessageRead[] {
  const nextMsgId = String(nextRead.message_id);
  const nextClientId = normalizeClientId(nextRead.client_id);
  const nextReaderKey = nextRead.reader.trim().toLowerCase();
  if (!nextMsgId || (!nextClientId && !nextReaderKey)) return prev;

  const idx = prev.findIndex((r) => {
    if (String(r.message_id) !== nextMsgId) return false;
    const rClientId = normalizeClientId(r.client_id);
    if (nextClientId || rClientId) {
      return rClientId === nextClientId;
    }
    return r.reader.trim().toLowerCase() === nextReaderKey;
  });
  if (idx === -1) {
    return [...prev, nextRead];
  }
  const updated = [...prev];
  updated[idx] = nextRead;
  return updated;
}

function getColorHex(colorId: string | undefined): string {
  if (!colorId) return FALLBACK_AVATAR_HEX;
  const found = ROOM_COLORS.find((c) => c.id === colorId);
  return found ? found.hex : FALLBACK_AVATAR_HEX;
}

function deduplicateMembers(list: RoomMember[]): RoomMember[] {
  const result: RoomMember[] = [];
  for (const item of list) {
    const itemClientId = normalizeClientId(item.client_id);
    const itemNameKey = item.member_name.trim().toLowerCase();
    if (!itemNameKey) continue;

    const existingIdx = result.findIndex((m) => {
      const mClientId = normalizeClientId(m.client_id);
      if (itemClientId && mClientId) {
        return mClientId === itemClientId;
      }
      if (item.id != null && m.id != null) {
        return m.id === item.id;
      }
      if (!itemClientId && !mClientId) {
        return m.member_name.trim().toLowerCase() === itemNameKey;
      }
      return false;
    });

    if (existingIdx === -1) {
      result.push(item);
    } else {
      const prevItem = result[existingIdx];
      const prevMs = new Date(prevItem.updated_at).getTime();
      const nextMs = new Date(item.updated_at).getTime();
      if (Number.isNaN(prevMs) || (!Number.isNaN(nextMs) && nextMs >= prevMs)) {
        result[existingIdx] = item;
      }
    }
  }
  return result;
}

function upsertMemberInList(prev: RoomMember[], nextMember: RoomMember): RoomMember[] {
  const nextClientId = normalizeClientId(nextMember.client_id);
  const nextNameKey = nextMember.member_name.trim().toLowerCase();
  if (!nextNameKey) return prev;

  const idx = prev.findIndex((m) => {
    const mClientId = normalizeClientId(m.client_id);
    if (nextClientId && mClientId) {
      return mClientId === nextClientId;
    }
    if (nextMember.id != null && m.id != null) {
      return m.id === nextMember.id;
    }
    if (!nextClientId && !mClientId) {
      return m.member_name.trim().toLowerCase() === nextNameKey;
    }
    return false;
  });

  if (idx === -1) {
    return deduplicateMembers([...prev, nextMember]);
  }
  const updated = [...prev];
  updated[idx] = nextMember;
  return deduplicateMembers(updated);
}

function isUniqueViolationError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const code = 'code' in err ? String((err as { code?: unknown }).code ?? '') : '';
  const msg = 'message' in err ? String((err as { message?: unknown }).message ?? '') : '';
  return code === '23505' || /duplicate key|unique constraint/i.test(msg);
}

type RealtimeChannelStatus =
  | 'CONNECTING'
  | 'SUBSCRIBED'
  | 'TIMED_OUT'
  | 'CHANNEL_ERROR'
  | 'CLOSED';

function isLikelyNetworkError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return true;
  }
  const message =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'message' in err
        ? String((err as { message: unknown }).message)
        : String(err ?? '');
  return /failed to fetch|networkerror|load failed|network request failed|fetch|offline|timeout/i.test(
    message
  );
}

function formatDetailedError(err: unknown, fallback: string): string {
  if (err && typeof err === 'object') {
    const record = err as {
      name?: unknown;
      code?: unknown;
      message?: unknown;
      details?: unknown;
    };
    const code = typeof record.code === 'string' && record.code.trim() ? record.code.trim() : '';
    const name = typeof record.name === 'string' && record.name.trim() ? record.name.trim() : '';
    const message =
      typeof record.message === 'string' && record.message.trim() ? record.message.trim() : '';
    const details =
      typeof record.details === 'string' && record.details.trim() ? record.details.trim() : '';

    const prefix = code ? `[${code}] ` : name && name !== 'Error' ? `${name}: ` : '';
    if (message) {
      return details && !message.includes(details)
        ? `${prefix}${message} (${details})`
        : `${prefix}${message}`;
    }
  }
  if (typeof err === 'string' && err.trim()) {
    return err.trim();
  }
  return fallback;
}

interface MemberAvatarProps {
  colorHex: string;
  isOnline: boolean;
  sizeClass?: string;
  dotSizeClass?: string;
  ringClass?: string;
  dotRingClass?: string;
}

const MemberAvatar: React.FC<MemberAvatarProps> = ({
  colorHex,
  isOnline,
  sizeClass = 'w-7 h-7',
  dotSizeClass = 'w-2.5 h-2.5',
  ringClass = '',
  dotRingClass = 'ring-2 ring-[#0F071A]',
}) => (
  <span className="relative inline-flex shrink-0" aria-hidden="true">
    <span
      className={`${sizeClass} rounded-full shrink-0 ${ringClass}`}
      style={{ backgroundColor: colorHex }}
    />
    {isOnline && (
      <span
        className={`absolute -bottom-0.5 -right-0.5 ${dotSizeClass} rounded-full bg-[#22C55E] ${dotRingClass}`}
      />
    )}
  </span>
);

export const SecretRoom: React.FC<SecretRoomProps> = ({
  room = DEFAULT_ROOM_ID,
  onBackToCalc,
}) => {
  const [clientId] = useState<string>(() => loadOrCreateClientId());
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [displayName, setDisplayName] = useState<string>(() => loadSavedName());
  const [draftName, setDraftName] = useState<string>(() => loadSavedName());
  const [messageText, setMessageText] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isLoadingMore, setIsLoadingMore] = useState<boolean>(false);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [isSending, setIsSending] = useState<boolean>(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [isEditingName, setIsEditingName] = useState<boolean>(() => !loadSavedName().trim());
  const [isSavingName, setIsSavingName] = useState<boolean>(false);
  const [isBrowserOnline, setIsBrowserOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [realtimeStatus, setRealtimeStatus] = useState<RealtimeChannelStatus>(() =>
    typeof navigator !== 'undefined' && !navigator.onLine ? 'CLOSED' : 'CONNECTING'
  );
  const [hasNetworkError, setHasNetworkError] = useState<boolean>(false);
  const [reconnectTick, setReconnectTick] = useState<number>(0);
  const [roomReads, setRoomReads] = useState<MessageRead[]>([]);
  const [expandedSeenMsgId, setExpandedSeenMsgId] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [visibilityTick, setVisibilityTick] = useState<number>(0);
  const [roomMembers, setRoomMembers] = useState<RoomMember[]>([]);
  const [roomMembersLoaded, setRoomMembersLoaded] = useState<boolean>(false);
  const [isMembersOpen, setIsMembersOpen] = useState<boolean>(false);
  const [isUpdatingColor, setIsUpdatingColor] = useState<boolean>(false);
  const [confirmRemoveKey, setConfirmRemoveKey] = useState<string | null>(null);
  const [removingMemberKey, setRemovingMemberKey] = useState<string | null>(null);
  const [confirmResetMembers, setConfirmResetMembers] = useState<boolean>(false);
  const [isResettingMembers, setIsResettingMembers] = useState<boolean>(false);
  const [confirmDeleteMsgId, setConfirmDeleteMsgId] = useState<string | null>(null);
  const [deletingMsgId, setDeletingMsgId] = useState<string | null>(null);
  const [isAdminEnabled, setIsAdminEnabled] = useState<boolean>(false);
  const [isAdminGranted, setIsAdminGranted] = useState<boolean>(
    () =>
      loadPersistedAdminStatus(clientId) ||
      loadSavedName().trim().toLowerCase() === ADMIN_USERNAME
  );
  const [isSelectMode, setIsSelectMode] = useState<boolean>(false);
  const [selectedMessageIds, setSelectedMessageIds] = useState<Set<string>>(() => new Set());
  const [isDeletingSelected, setIsDeletingSelected] = useState<boolean>(false);
  const [confirmClearAllMessages, setConfirmClearAllMessages] = useState<boolean>(false);
  const [isClearingAllMessages, setIsClearingAllMessages] = useState<boolean>(false);
  const [onlineUsers, setOnlineUsers] = useState<Set<string>>(() => new Set());
  const [onlineClientIds, setOnlineClientIds] = useState<Set<string>>(() => new Set());
  const [isManualOffline, setIsManualOffline] = useState<boolean>(false);
  const [notificationsEnabled, setNotificationsEnabled] = useState<boolean>(() =>
    loadNotifyEnabled()
  );
  const [isUpdatingNotify, setIsUpdatingNotify] = useState<boolean>(false);
  const [replyingTo, setReplyingTo] = useState<ReplyTarget | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const [deletedMessageIds, setDeletedMessageIds] = useState<Set<string>>(() => new Set());
  const [swipingMsg, setSwipingMsg] = useState<{ id: string; offsetX: number } | null>(null);
  const [isPinnedOpen, setIsPinnedOpen] = useState<boolean>(false);
  const [pinningMsgId, setPinningMsgId] = useState<string | null>(null);

  const feedRef = useRef<HTMLDivElement | null>(null);
  const listEndRef = useRef<HTMLDivElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const messageInputRef = useRef<HTMLInputElement | null>(null);
  const messageElementRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const highlightTimeoutRef = useRef<number | null>(null);
  const replySwipeRef = useRef<{
    msgId: string;
    isOwn: boolean;
    startX: number;
    startY: number;
    offsetX: number;
    isHorizontal: boolean | null;
  } | null>(null);
  const didSwipeRef = useRef<boolean>(false);
  const skipNextInitialFetchRef = useRef<boolean>(false);
  const isMountedRef = useRef<boolean>(true);
  const hasLoadedOnceRef = useRef<boolean>(false);
  const prependScrollSnapshotRef = useRef<{ height: number; top: number } | null>(null);
  const latestMessageIdRef = useRef<string | null>(null);
  const lastMarkedKeyRef = useRef<string | null>(null);
  const initialLastReadTsRef = useRef<string | null>(loadLastReadTs());
  const autoClaimedNameRef = useRef<string | null>(null);
  const roomMembersRef = useRef<RoomMember[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const notificationsEnabledRef = useRef<boolean>(notificationsEnabled);
  const isTogglingNotifyRef = useRef<boolean>(false);
  const isManualOfflineRef = useRef<boolean>(isManualOffline);
  const trimmedNameRef = useRef<string>(displayName.trim());
  const knownMessageIdsRef = useRef<Set<string>>(new Set());
  const presenceChannelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const presenceSubscribedRef = useRef<boolean>(false);
  const isWindowFocusedRef = useRef<boolean>(
    typeof document !== 'undefined' && typeof document.hasFocus === 'function'
      ? document.hasFocus()
      : true
  );

  const latestMessage = messages.length > 0 ? messages[messages.length - 1] : null;
  const latestMessageId = latestMessage ? String(latestMessage.id) : null;
  const latestMessageSender = latestMessage ? latestMessage.sender : '';
  const latestMessageCreatedAt = latestMessage ? latestMessage.created_at : null;

  useEffect(() => {
    latestMessageIdRef.current = latestMessageId;
  }, [latestMessageId]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (highlightTimeoutRef.current !== null) {
        window.clearTimeout(highlightTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!replyingTo) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setReplyingTo(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [replyingTo]);

  useEffect(() => {
    roomMembersRef.current = roomMembers;
  }, [roomMembers]);

  useEffect(() => {
    notificationsEnabledRef.current = notificationsEnabled;
  }, [notificationsEnabled]);

  useEffect(() => {
    trimmedNameRef.current = displayName.trim();
  }, [displayName]);

  useEffect(() => {
    isManualOfflineRef.current = isManualOffline;
  }, [isManualOffline]);

  useEffect(() => {
    hasLoadedOnceRef.current = false;
    lastMarkedKeyRef.current = null;
    autoClaimedNameRef.current = null;
    initialLastReadTsRef.current = loadLastReadTs();
    knownMessageIdsRef.current.clear();
    setRoomReads([]);
    setExpandedSeenMsgId(null);
    setRoomMembers([]);
    setRoomMembersLoaded(false);
    setConfirmRemoveKey(null);
    setConfirmResetMembers(false);
    setConfirmDeleteMsgId(null);
    setIsAdminEnabled(false);
    setIsSelectMode(false);
    setSelectedMessageIds(new Set());
    setConfirmClearAllMessages(false);
    setOnlineUsers(new Set());
    setOnlineClientIds(new Set());
    setIsManualOffline(false);
    setReplyingTo(null);
    setHighlightedMsgId(null);
    setDeletedMessageIds(new Set());
    setSwipingMsg(null);
    setIsPinnedOpen(false);
    setPinningMsgId(null);
  }, [room]);

  useEffect(() => {
    if (!expandedSeenMsgId) return;
    const handleOutsidePointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      const scopeEl = target?.closest('[data-seen-scope]');
      if (!scopeEl || scopeEl.getAttribute('data-seen-scope') !== expandedSeenMsgId) {
        setExpandedSeenMsgId(null);
      }
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown);
    };
  }, [expandedSeenMsgId]);

  const getOrCreateAudioContext = (): AudioContext | null => {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      audioCtxRef.current = new AudioCtx();
    }
    if (audioCtxRef.current.state === 'suspended') {
      void audioCtxRef.current.resume().catch(() => {});
    }
    return audioCtxRef.current;
  };

  const warmUpAudioContext = () => {
    if (!notificationsEnabledRef.current) return;
    try {
      getOrCreateAudioContext();
    } catch {
      // Ignore Web Audio initialization errors on restricted environments
    }
  };

  const playIMessageChime = () => {
    if (!notificationsEnabledRef.current) return;
    try {
      const ctx = getOrCreateAudioContext();
      if (!ctx) return;

      const scheduleNotes = () => {
        const now = ctx.currentTime + 0.01;

        // Soft two-note ascending iMessage-style ping: B5 -> E6
        const notes = [
          { freq: 987.77, start: now, duration: 0.14, peak: 0.13 },
          { freq: 1318.51, start: now + 0.085, duration: 0.27, peak: 0.16 },
        ];

        for (const note of notes) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(note.freq, note.start);

          gain.gain.setValueAtTime(0.0001, note.start);
          gain.gain.linearRampToValueAtTime(note.peak, note.start + 0.012);
          gain.gain.exponentialRampToValueAtTime(0.0001, note.start + note.duration);

          osc.connect(gain);
          gain.connect(ctx.destination);

          osc.start(note.start);
          osc.stop(note.start + note.duration + 0.02);
        }
      };

      if (ctx.state === 'suspended') {
        void ctx.resume().then(scheduleNotes).catch(() => {});
      } else {
        scheduleNotes();
      }
    } catch {
      // Ignore audio playback errors
    }
  };

  // Ensure no push subscription leaks in public.push_subscriptions when alerts are OFF
  useEffect(() => {
    if (notificationsEnabled || !isBrowserOnline) return;
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;

    let cancelled = false;
    async function ensureNoDanglingSubscription() {
      try {
        const reg = await navigator.serviceWorker.getRegistration();
        if (cancelled || notificationsEnabledRef.current || isTogglingNotifyRef.current || !reg?.pushManager) return;
        const sub = await reg.pushManager.getSubscription();
        if (cancelled || notificationsEnabledRef.current || isTogglingNotifyRef.current || !sub) return;

        const endpoint = sub.endpoint;
        if (endpoint) {
          const { error: deleteError } = await supabase
            .from('push_subscriptions')
            .delete()
            .eq('endpoint', endpoint);
          if (deleteError) {
            console.error('[SecretRoom] Failed to delete dangling push subscription:', deleteError);
          }
        }
        if (cancelled || notificationsEnabledRef.current || isTogglingNotifyRef.current) return;
        await sub.unsubscribe();
      } catch (err) {
        console.error('[SecretRoom] Error cleaning up push subscription:', err);
      }
    }

    void ensureNoDanglingSubscription();
    return () => {
      cancelled = true;
    };
  }, [isBrowserOnline, notificationsEnabled]);

  // Keep subscriber_name in sync when alerts are ON and displayName changes
  useEffect(() => {
    if (!notificationsEnabled || !isBrowserOnline) return;
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;

    const subscriberName = displayName.trim() || 'Member';
    let cancelled = false;

    async function syncSubscriptionDisplayName() {
      try {
        const reg = await navigator.serviceWorker.getRegistration();
        if (cancelled || !reg?.pushManager) return;
        const sub = await reg.pushManager.getSubscription();
        if (cancelled || !sub) return;

        const json = sub.toJSON();
        const endpoint = sub.endpoint || json.endpoint;
        const p256dh = json.keys?.p256dh ?? '';
        const auth = json.keys?.auth ?? '';
        if (!endpoint) return;

        if (p256dh && auth) {
          const { error: upsertError } = await supabase.from('push_subscriptions').upsert(
            {
              room,
              subscriber_name: subscriberName,
              endpoint,
              p256dh,
              auth,
            },
            { onConflict: 'endpoint' }
          );
          if (upsertError) {
            console.error('[SecretRoom] Failed to sync push subscription name:', upsertError);
          }
        } else {
          const { error: updateError } = await supabase
            .from('push_subscriptions')
            .update({ subscriber_name: subscriberName, room })
            .eq('endpoint', endpoint);
          if (updateError) {
            console.error('[SecretRoom] Failed to update push subscription name:', updateError);
          }
        }
      } catch (err) {
        console.error('[SecretRoom] Error syncing push subscription name:', err);
      }
    }

    void syncSubscriptionDisplayName();
    return () => {
      cancelled = true;
    };
  }, [displayName, isBrowserOnline, notificationsEnabled, room]);

  useEffect(() => {
    if (!latestMessageCreatedAt) return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;

    const latestMs = new Date(latestMessageCreatedAt).getTime();
    if (Number.isNaN(latestMs)) return;

    try {
      const existingRaw = loadLastReadTs();
      const existingMs = existingRaw ? new Date(existingRaw).getTime() : NaN;
      if (Number.isNaN(existingMs) || latestMs > existingMs) {
        localStorage.setItem(LAST_READ_TS_STORAGE_KEY, latestMessageCreatedAt);
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [latestMessageCreatedAt, visibilityTick]);

  const firstUnreadMessageId = useMemo(() => {
    const cutoffRaw = initialLastReadTsRef.current;
    if (!cutoffRaw || messages.length === 0) return null;

    const cutoffMs = new Date(cutoffRaw).getTime();
    if (Number.isNaN(cutoffMs)) return null;

    const cleanReader = displayName.trim().toLowerCase();
    const firstUnread = messages.find((msg) => {
      const msgMs = new Date(msg.created_at).getTime();
      if (Number.isNaN(msgMs)) return false;
      const msgClientId = normalizeClientId(msg.client_id);
      const isSelfMsg = msgClientId
        ? msgClientId === clientId
        : msg.sender.trim().toLowerCase() === cleanReader;
      return msgMs > cutoffMs && !isSelfMsg;
    });

    return firstUnread ? String(firstUnread.id) : null;
  }, [clientId, displayName, messages]);

  useEffect(() => {
    const bumpVisibilityIfVisible = () => {
      if (document.visibilityState === 'visible') {
        setVisibilityTick((prev) => prev + 1);
      }
    };

    document.addEventListener('visibilitychange', bumpVisibilityIfVisible);
    window.addEventListener('focus', bumpVisibilityIfVisible);
    return () => {
      document.removeEventListener('visibilitychange', bumpVisibilityIfVisible);
      window.removeEventListener('focus', bumpVisibilityIfVisible);
    };
  }, []);

  useEffect(() => {
    const handleOnline = () => {
      setIsBrowserOnline(true);
      setHasNetworkError(false);
      setErrorText(null);
      setRealtimeStatus('CONNECTING');
      setReconnectTick((prev) => prev + 1);
    };

    const handleOffline = () => {
      setIsBrowserOnline(false);
      setRealtimeStatus('CLOSED');
      setErrorText('You are offline. Reconnect to load or send messages.');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(DISPLAY_NAME_STORAGE_KEY, displayName);
    } catch {
      // Ignore storage quota errors
    }
  }, [displayName]);

  useEffect(() => {
    let isMounted = true;

    async function loadInitialMessages() {
      if (!hasLoadedOnceRef.current) {
        setIsLoading(true);
      }
      setErrorText(null);

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        if (isMounted) {
          setIsBrowserOnline(false);
          setHasNetworkError(true);
          setRealtimeStatus('CLOSED');
          setErrorText('You are offline. Connect to the internet to sync messages.');
          setIsLoading(false);
        }
        return;
      }

      try {
        const [unpinnedRes, pinnedRes] = await Promise.all([
          supabase
            .from('messages')
            .select(MESSAGE_SELECT_COLUMNS)
            .eq('room', room)
            .or('is_pinned.is.null,is_pinned.eq.false')
            .order('created_at', { ascending: false })
            .limit(PAGE_SIZE + 1),
          supabase
            .from('messages')
            .select(MESSAGE_SELECT_COLUMNS)
            .eq('room', room)
            .eq('is_pinned', true)
            .order('created_at', { ascending: true }),
        ]);

        if (!isMounted) return;

        if (unpinnedRes.error) {
          const offlineNow = isLikelyNetworkError(unpinnedRes.error);
          setHasNetworkError(offlineNow);
          setErrorText(
            offlineNow
              ? 'Unable to reach the server. Check your internet connection.'
              : unpinnedRes.error.message || 'Unable to load messages.'
          );
          return;
        }

        setHasNetworkError(false);

        const unpinnedRows = Array.isArray(unpinnedRes.data)
          ? (unpinnedRes.data as ChatMessage[])
          : [];
        const pinnedRows =
          !pinnedRes.error && Array.isArray(pinnedRes.data)
            ? (pinnedRes.data as ChatMessage[])
            : [];

        const moreAvailable = unpinnedRows.length > PAGE_SIZE;
        const latestPageChronological = unpinnedRows.slice(0, PAGE_SIZE).reverse();

        const [decodedUnpinned, decodedPinned] = await Promise.all([
          Promise.all(latestPageChronological.map((row) => decodeChatMessage(row))),
          Promise.all(pinnedRows.map((row) => decodeChatMessage(row))),
        ]);

        if (isMounted) {
          const combined = capLatestMessages([...decodedPinned, ...decodedUnpinned]);
          for (const item of combined) {
            knownMessageIdsRef.current.add(String(item.id));
          }
          prependScrollSnapshotRef.current = null;
          if (!hasLoadedOnceRef.current) {
            setMessages(combined);
            setHasMore(
              moreAvailable && countUnpinnedMessages(combined) < MAX_STORED_MESSAGES
            );
            hasLoadedOnceRef.current = true;
          } else {
            setMessages((prev) => capLatestMessages([...prev, ...combined]));
          }
        }
      } catch (err) {
        if (isMounted) {
          setHasNetworkError(true);
          setErrorText(
            isLikelyNetworkError(err)
              ? 'You appear to be offline. Messages could not be loaded.'
              : 'Unable to load messages right now.'
          );
        }
      } finally {
        if (isMounted) {
          setIsLoading(false);
        }
      }
    }

    async function loadRoomMembers() {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;

      try {
        const { data, error } = await supabase
          .from('room_members')
          .select('id, room, member_name, color_id, updated_at, client_id')
          .eq('room', room)
          .order('id', { ascending: true });

        if (!isMounted || error || !Array.isArray(data)) return;

        setRoomMembers(deduplicateMembers(data as RoomMember[]));
        setRoomMembersLoaded(true);
      } catch {
        // Ignore offline errors while loading members
      }
    }

    if (skipNextInitialFetchRef.current) {
      skipNextInitialFetchRef.current = false;
    } else {
      loadInitialMessages();
      loadRoomMembers();
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setRealtimeStatus('CLOSED');
      return () => {
        isMounted = false;
      };
    }

    setRealtimeStatus('CONNECTING');

    const channel = supabase
      .channel(`secret-room-${room}-${reconnectTick}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'messages',
          filter: `room=eq.${room}`,
        },
        async (payload) => {
          const incoming = payload.new as ChatMessage | null;
          if (!incoming || incoming.room !== room || !isMounted) return;

          try {
            const decodedIncoming = await decodeChatMessage(incoming);
            if (!isMounted) return;

            const incomingId = String(decodedIncoming.id);
            const alreadyKnown = knownMessageIdsRef.current.has(incomingId);
            knownMessageIdsRef.current.add(incomingId);

            setMessages((prev) => {
              if (prev.some((msg) => String(msg.id) === incomingId)) {
                return prev;
              }
              return capLatestMessages([...prev, decodedIncoming]);
            });

            const incomingClientId = normalizeClientId(decodedIncoming.client_id);
            const isFromSelf = incomingClientId
              ? incomingClientId === clientId
              : decodedIncoming.sender.trim().toLowerCase() ===
                trimmedNameRef.current.trim().toLowerCase();

            if (!alreadyKnown && notificationsEnabledRef.current && !isFromSelf) {
              playIMessageChime();
            }
          } catch {
            // Safely ignore malformed realtime payloads
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'messages',
          filter: `room=eq.${room}`,
        },
        async (payload) => {
          const updated = payload.new as ChatMessage | null;
          if (!updated || updated.room !== room || !isMounted) return;

          try {
            const decodedUpdated = await decodeChatMessage(updated);
            if (!isMounted) return;

            const updatedId = String(decodedUpdated.id);
            knownMessageIdsRef.current.add(updatedId);

            setMessages((prev) => {
              const exists = prev.some((msg) => String(msg.id) === updatedId);
              if (exists) {
                return capLatestMessages(
                  prev.map((msg) => (String(msg.id) === updatedId ? decodedUpdated : msg))
                );
              }
              if (decodedUpdated.is_pinned) {
                return capLatestMessages([...prev, decodedUpdated]);
              }
              return prev;
            });
          } catch {
            // Safely ignore malformed realtime update payloads
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'DELETE',
          schema: 'public',
          table: 'messages',
        },
        (payload) => {
          if (!isMounted) return;
          const oldRow = payload.old as Partial<ChatMessage> | null;
          if (!oldRow || oldRow.id == null) return;
          if (oldRow.room && oldRow.room !== room) return;

          const deletedId = String(oldRow.id);
          knownMessageIdsRef.current.delete(deletedId);
          setDeletedMessageIds((prev) => {
            if (prev.has(deletedId)) return prev;
            const next = new Set(prev);
            next.add(deletedId);
            return next;
          });
          setMessages((prev) => prev.filter((msg) => String(msg.id) !== deletedId));
          setRoomReads((prev) =>
            prev.filter((read) => String(read.message_id) !== deletedId)
          );
          setExpandedSeenMsgId((prev) => (prev === deletedId ? null : prev));
          setConfirmDeleteMsgId((prev) => (prev === deletedId ? null : prev));
          setReplyingTo((prev) => (prev && prev.id === deletedId ? null : prev));
          setSelectedMessageIds((prev) => {
            if (!prev.has(deletedId)) return prev;
            const next = new Set(prev);
            next.delete(deletedId);
            return next;
          });
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'message_reads',
          filter: `room=eq.${room}`,
        },
        (payload) => {
          if (!isMounted) return;

          if (payload.eventType === 'DELETE') {
            const oldRow = payload.old as Partial<MessageRead> | null;
            if (!oldRow) return;
            const oldMsgId = oldRow.message_id != null ? String(oldRow.message_id) : null;
            const oldClientId = normalizeClientId(oldRow.client_id);
            const oldReaderKey = oldRow.reader ? String(oldRow.reader).trim().toLowerCase() : '';
            if (!oldMsgId && !oldClientId && !oldReaderKey) return;
            setRoomReads((prev) =>
              prev.filter((r) => {
                if (oldMsgId && String(r.message_id) !== oldMsgId) {
                  return true;
                }
                if (!oldClientId && !oldReaderKey) {
                  return oldMsgId ? String(r.message_id) !== oldMsgId : true;
                }
                const rClientId = normalizeClientId(r.client_id);
                if (oldClientId || rClientId) {
                  return rClientId !== oldClientId;
                }
                return oldReaderKey ? r.reader.trim().toLowerCase() !== oldReaderKey : true;
              })
            );
            return;
          }

          const incomingRead = payload.new as Partial<MessageRead> | null;
          if (
            !incomingRead ||
            !incomingRead.room ||
            incomingRead.room !== room ||
            incomingRead.message_id == null ||
            !incomingRead.reader
          ) {
            return;
          }

          const normalized = normalizeMessageRead({
            message_id: incomingRead.message_id,
            room: incomingRead.room,
            reader: incomingRead.reader,
            seen_at: incomingRead.seen_at ?? new Date().toISOString(),
            client_id: incomingRead.client_id,
          });

          setRoomReads((prev) => upsertReadInList(prev, normalized));
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'room_members',
          filter: `room=eq.${room}`,
        },
        (payload) => {
          if (!isMounted) return;

          if (payload.eventType === 'DELETE') {
            const oldRow = payload.old as Partial<RoomMember> | null;
            if (!oldRow) return;
            const oldClientId = normalizeClientId(oldRow.client_id);
            setRoomMembers((prev) =>
              prev.filter((m) => {
                if (oldRow.id != null && m.id != null) {
                  return m.id !== oldRow.id;
                }
                const mClientId = normalizeClientId(m.client_id);
                if (oldClientId || mClientId) {
                  return mClientId !== oldClientId;
                }
                if (oldRow.member_name) {
                  return (
                    m.member_name.trim().toLowerCase() !==
                    oldRow.member_name.trim().toLowerCase()
                  );
                }
                return true;
              })
            );
            return;
          }

          const incomingMember = payload.new as Partial<RoomMember> | null;
          if (
            !incomingMember ||
            incomingMember.room !== room ||
            !incomingMember.member_name ||
            !incomingMember.color_id
          ) {
            return;
          }

          setRoomMembers((prev) => upsertMemberInList(prev, incomingMember as RoomMember));
        }
      )
      .subscribe((status) => {
        if (!isMounted) return;
        if (status === 'SUBSCRIBED') {
          setRealtimeStatus('SUBSCRIBED');
          setHasNetworkError(false);
        } else if (
          status === 'TIMED_OUT' ||
          status === 'CHANNEL_ERROR' ||
          status === 'CLOSED'
        ) {
          setRealtimeStatus(status);
        } else {
          setRealtimeStatus('CONNECTING');
        }
      });

    return () => {
      isMounted = false;
      try {
        void supabase.removeChannel(channel).catch(() => {});
      } catch {
        // Ignore cleanup errors while offline
      }
    };
  }, [reconnectTick, room]);

  // Dedicated Supabase Realtime Presence channel keyed by persistent clientId
  useEffect(() => {
    if (!isBrowserOnline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      presenceSubscribedRef.current = false;
      presenceChannelRef.current = null;
      setOnlineUsers(new Set());
      setOnlineClientIds(new Set());
      return;
    }

    let isMounted = true;
    presenceSubscribedRef.current = false;

    const presenceChannel = supabase.channel(`secret-presence-${room}`, {
      config: { presence: { key: clientId } },
    });
    presenceChannelRef.current = presenceChannel;

    const syncOnlineUsers = () => {
      if (!isMounted) return;
      const state = presenceChannel.presenceState<{
        client_id?: unknown;
        member_name?: unknown;
      }>();
      const nextOnlineNames = new Set<string>();
      const nextOnlineClients = new Set<string>();

      for (const [presenceKey, entries] of Object.entries(state)) {
        if (!Array.isArray(entries) || entries.length === 0) continue;
        const latestEntry = entries[entries.length - 1];
        if (!latestEntry || typeof latestEntry !== 'object') continue;

        const rawClientId =
          'client_id' in latestEntry
            ? (latestEntry as { client_id?: unknown }).client_id
            : undefined;
        const entryClientId =
          typeof rawClientId === 'string' && rawClientId.trim()
            ? rawClientId.trim()
            : presenceKey.trim() || null;

        if (entryClientId) {
          nextOnlineClients.add(entryClientId);
        }

        const rawName =
          'member_name' in latestEntry
            ? (latestEntry as { member_name?: unknown }).member_name
            : undefined;
        if (typeof rawName === 'string' && rawName.trim()) {
          nextOnlineNames.add(rawName.trim().toLowerCase());
        }
      }

      setOnlineClientIds(nextOnlineClients);
      setOnlineUsers(nextOnlineNames);
    };

    const isScreenActivelyVisible = () => {
      if (typeof document === 'undefined') return true;
      if (document.visibilityState !== 'visible') return false;
      return isWindowFocusedRef.current;
    };

    const trackIfActive = () => {
      const cleanName = trimmedNameRef.current.trim();
      if (
        !isMounted ||
        !presenceSubscribedRef.current ||
        !cleanName ||
        !isBrowserOnline ||
        isManualOfflineRef.current ||
        !isScreenActivelyVisible()
      ) {
        return;
      }
      void presenceChannel
        .track({
          client_id: clientId,
          member_name: cleanName,
          online_at: new Date().toISOString(),
        })
        .catch(() => {});
    };

    const markPresenceAway = () => {
      if (!isMounted || !presenceSubscribedRef.current) return;
      void presenceChannel.untrack().catch(() => {});
    };

    const handleVisibilityChange = () => {
      if (!isMounted) return;
      if (document.visibilityState !== 'visible') {
        markPresenceAway();
      } else {
        isWindowFocusedRef.current =
          typeof document.hasFocus === 'function' ? document.hasFocus() : true;
        trackIfActive();
      }
    };

    const handleWindowFocus = () => {
      isWindowFocusedRef.current = true;
      if (!isMounted) return;
      if (document.visibilityState === 'visible') {
        trackIfActive();
      }
    };

    const handleWindowBlur = () => {
      isWindowFocusedRef.current = false;
      markPresenceAway();
    };

    const handlePageHide = () => {
      isWindowFocusedRef.current = false;
      markPresenceAway();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleWindowFocus);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('pagehide', handlePageHide);
    const heartbeatIntervalId = window.setInterval(() => {
      trackIfActive();
    }, 25000);

    presenceChannel
      .on('presence', { event: 'sync' }, syncOnlineUsers)
      .subscribe((status) => {
        if (!isMounted) return;
        if (status === 'SUBSCRIBED') {
          presenceSubscribedRef.current = true;
          isWindowFocusedRef.current =
            typeof document !== 'undefined' && typeof document.hasFocus === 'function'
              ? document.hasFocus()
              : true;
          if (isScreenActivelyVisible()) {
            trackIfActive();
          } else {
            void presenceChannel.untrack().catch(() => {});
          }
        } else if (
          status === 'TIMED_OUT' ||
          status === 'CHANNEL_ERROR' ||
          status === 'CLOSED'
        ) {
          presenceSubscribedRef.current = false;
        }
      });

    return () => {
      isMounted = false;
      presenceSubscribedRef.current = false;
      presenceChannelRef.current = null;
      window.clearInterval(heartbeatIntervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleWindowFocus);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('pagehide', handlePageHide);
      try {
        void presenceChannel.untrack().catch(() => {});
        void supabase.removeChannel(presenceChannel).catch(() => {});
      } catch {
        // Ignore cleanup errors while offline
      }
    };
  }, [clientId, isBrowserOnline, reconnectTick, room]);

  // Update active Presence payload in place when displayName or manual offline status changes
  useEffect(() => {
    const presenceChannel = presenceChannelRef.current;
    if (!presenceChannel || !presenceSubscribedRef.current || !isBrowserOnline) return;
    const cleanName = displayName.trim();
    if (
      !cleanName ||
      isManualOffline ||
      (typeof document !== 'undefined' && document.visibilityState !== 'visible') ||
      !isWindowFocusedRef.current
    ) {
      void presenceChannel.untrack().catch(() => {});
      return;
    }
    void presenceChannel
      .track({
        client_id: clientId,
        member_name: cleanName,
        online_at: new Date().toISOString(),
      })
      .catch(() => {});
  }, [clientId, displayName, isBrowserOnline, isManualOffline]);

  const loadedMessageIdsKey = useMemo(
    () => messages.map((msg) => String(msg.id)).join(','),
    [messages]
  );

  // Fetch persisted read receipts for loaded messages in this room
  useEffect(() => {
    let isMounted = true;

    if (!loadedMessageIdsKey) {
      setRoomReads([]);
      return () => {
        isMounted = false;
      };
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return () => {
        isMounted = false;
      };
    }

    const msgIds = loadedMessageIdsKey.split(',').filter(Boolean);
    const msgIdSet = new Set(msgIds);

    async function fetchRoomReads() {
      try {
        const { data, error } = await supabase
          .from('message_reads')
          .select('message_id, room, reader, seen_at, client_id')
          .eq('room', room)
          .in('message_id', msgIds)
          .order('seen_at', { ascending: true });

        if (!isMounted || error || !Array.isArray(data)) {
          return;
        }

        setRoomReads((prev) => {
          let next = prev.filter((r) => msgIdSet.has(String(r.message_id)));
          for (const row of data) {
            next = upsertReadInList(
              next,
              normalizeMessageRead(
                row as {
                  message_id: string | number;
                  room: string;
                  reader: string;
                  seen_at: string;
                  client_id?: string | null;
                }
              )
            );
          }
          return next;
        });
      } catch {
        // Ignore offline/network errors during background read-receipt fetch
      }
    }

    void fetchRoomReads();

    return () => {
      isMounted = false;
    };
  }, [loadedMessageIdsKey, reconnectTick, room]);

  // Record read receipt when viewing the latest message in a visible tab
  useEffect(() => {
    const cleanReader = displayName.trim();
    if (!latestMessageId || !cleanReader) return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    const latestMsgClientId = normalizeClientId(latestMessage?.client_id);
    const isLatestFromSelf = latestMsgClientId
      ? latestMsgClientId === clientId
      : latestMessageSender.trim().toLowerCase() === cleanReader.toLowerCase();
    if (isLatestFromSelf) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;

    const markKey = `${latestMessageId}:${clientId}:${cleanReader.toLowerCase()}`;
    if (lastMarkedKeyRef.current === markKey) return;
    lastMarkedKeyRef.current = markKey;

    let isMounted = true;

    async function markAsSeen() {
      try {
        const { data, error } = await supabase
          .from('message_reads')
          .upsert(
            {
              message_id: latestMessageId,
              room,
              reader: cleanReader,
              seen_at: new Date().toISOString(),
              client_id: clientId,
            },
            { onConflict: 'message_id,client_id' }
          )
          .select('message_id, room, reader, seen_at, client_id')
          .single();

        if (!isMounted) return;

        if (error) {
          if (isUniqueViolationError(error)) {
            const fallback = await supabase
              .from('message_reads')
              .upsert(
                {
                  message_id: latestMessageId,
                  room,
                  reader: cleanReader,
                  seen_at: new Date().toISOString(),
                  client_id: clientId,
                },
                { onConflict: 'message_id,reader' }
              )
              .select('message_id, room, reader, seen_at, client_id')
              .single();
            if (!isMounted) return;
            if (!fallback.error && fallback.data) {
              setRoomReads((prev) =>
                upsertReadInList(
                  prev,
                  normalizeMessageRead(
                    fallback.data as {
                      message_id: string | number;
                      room: string;
                      reader: string;
                      seen_at: string;
                      client_id?: string | null;
                    }
                  )
                )
              );
              return;
            }
          }
          lastMarkedKeyRef.current = null;
          return;
        }

        if (data) {
          const normalized = normalizeMessageRead(
            data as {
              message_id: string | number;
              room: string;
              reader: string;
              seen_at: string;
              client_id?: string | null;
            }
          );
          setRoomReads((prev) => upsertReadInList(prev, normalized));
        }
      } catch {
        lastMarkedKeyRef.current = null;
      }
    }

    void markAsSeen();

    return () => {
      isMounted = false;
    };
  }, [
    clientId,
    displayName,
    isBrowserOnline,
    latestMessage?.client_id,
    latestMessageId,
    latestMessageSender,
    reconnectTick,
    room,
    visibilityTick,
  ]);

  useEffect(() => {
    const feedEl = feedRef.current;
    const snapshot = prependScrollSnapshotRef.current;

    if (snapshot && feedEl) {
      prependScrollSnapshotRef.current = null;
      feedEl.scrollTop = snapshot.top + (feedEl.scrollHeight - snapshot.height);
      return;
    }

    listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const handleLoadMore = async () => {
    const currentUnpinned = messages.filter((msg) => !msg.is_pinned);
    if (
      isLoadingMore ||
      !hasMore ||
      currentUnpinned.length === 0 ||
      currentUnpinned.length >= MAX_STORED_MESSAGES
    ) {
      return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsBrowserOnline(false);
      setHasNetworkError(true);
      setErrorText('You are offline. Reconnect to load older messages.');
      return;
    }

    const oldestUnpinnedMessage = currentUnpinned[0];
    setIsLoadingMore(true);
    setErrorText(null);

    try {
      const { data, error } = await supabase
        .from('messages')
        .select(MESSAGE_SELECT_COLUMNS)
        .eq('room', room)
        .or('is_pinned.is.null,is_pinned.eq.false')
        .lt('created_at', oldestUnpinnedMessage.created_at)
        .order('created_at', { ascending: false })
        .limit(PAGE_SIZE + 1);

      if (!isMountedRef.current) return;

      if (error) {
        const offlineNow = isLikelyNetworkError(error);
        setHasNetworkError(offlineNow);
        setErrorText(
          offlineNow
            ? 'Connection lost while loading older messages.'
            : error.message || 'Unable to load older messages.'
        );
        return;
      }

      setHasNetworkError(false);

      const rows = Array.isArray(data) ? (data as ChatMessage[]) : [];
      const moreAvailable = rows.length > PAGE_SIZE;
      const olderPageChronological = rows.slice(0, PAGE_SIZE).reverse();

      const decoded = await Promise.all(
        olderPageChronological.map((row) => decodeChatMessage(row))
      );

      if (!isMountedRef.current) return;

      if (feedRef.current) {
        prependScrollSnapshotRef.current = {
          height: feedRef.current.scrollHeight,
          top: feedRef.current.scrollTop,
        };
      }

      let reachedCap = false;
      setMessages((prev) => {
        const existingIds = new Set(prev.map((msg) => String(msg.id)));
        const uniqueOlder = decoded.filter((msg) => !existingIds.has(String(msg.id)));
        const remainingCapacity = Math.max(
          0,
          MAX_STORED_MESSAGES - countUnpinnedMessages(prev)
        );
        const clippedOlder =
          uniqueOlder.length > remainingCapacity
            ? uniqueOlder.slice(uniqueOlder.length - remainingCapacity)
            : uniqueOlder;
        const next = capLatestMessages([...clippedOlder, ...prev]);
        reachedCap = countUnpinnedMessages(next) >= MAX_STORED_MESSAGES;
        return next;
      });
      setHasMore(moreAvailable && !reachedCap);
    } catch (err) {
      if (isMountedRef.current) {
        setHasNetworkError(true);
        setErrorText(
          isLikelyNetworkError(err)
            ? 'You are offline. Older messages could not be loaded.'
            : err instanceof Error
              ? err.message
              : 'Unable to load older messages.'
        );
      }
    } finally {
      if (isMountedRef.current) {
        setIsLoadingMore(false);
      }
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSending) return;

    const cleanSender = displayName.trim();
    const cleanText = messageText.trim();

    if (!cleanSender) {
      setErrorText('Set a display name before sending.');
      setIsEditingName(true);
      setTimeout(() => nameInputRef.current?.focus(), 0);
      return;
    }

    if (!cleanText) return;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsBrowserOnline(false);
      setHasNetworkError(true);
      setRealtimeStatus('CLOSED');
      setErrorText('You are offline. Message not sent — reconnect and try again.');
      return;
    }

    setIsSending(true);
    setErrorText(null);

    const activeReply = replyingTo;

    try {
      const [encryptedText, encryptedReplyText] = await Promise.all([
        encryptMessage(cleanText),
        activeReply ? encryptMessage(activeReply.text) : Promise.resolve(null),
      ]);

      const insertPayload: Record<string, unknown> = {
        room,
        sender: cleanSender,
        text: encryptedText,
        client_id: clientId,
      };
      if (activeReply) {
        insertPayload.reply_to_id = String(activeReply.id);
        insertPayload.reply_to_sender = activeReply.sender;
        insertPayload.reply_to_text = encryptedReplyText;
      }

      const { data, error } = await supabase
        .from('messages')
        .insert(insertPayload)
        .select(MESSAGE_SELECT_COLUMNS)
        .single();

      if (!isMountedRef.current) return;

      if (error) {
        const offlineNow = isLikelyNetworkError(error);
        setHasNetworkError(offlineNow);
        setErrorText(
          offlineNow
            ? 'Connection failed. Message could not be sent while offline.'
            : error.message || 'Failed to send message.'
        );
        return;
      }

      setHasNetworkError(false);

      if (data) {
        const inserted = data as ChatMessage;
        knownMessageIdsRef.current.add(String(inserted.id));
        setMessages((prev) => {
          if (prev.some((msg) => String(msg.id) === String(inserted.id))) {
            return prev;
          }
          return capLatestMessages([
            ...prev,
            {
              ...inserted,
              text: cleanText,
              reply_to_id: activeReply ? activeReply.id : inserted.reply_to_id ?? null,
              reply_to_sender: activeReply ? activeReply.sender : inserted.reply_to_sender ?? null,
              reply_to_text: activeReply ? activeReply.text : null,
              is_pinned: Boolean(inserted.is_pinned),
            },
          ]);
        });
      }

      setMessageText('');
      setReplyingTo(null);
      setIsEditingName(false);
      messageInputRef.current?.focus();

      // Auto-join sender to room_members and prune unpinned messages past 200 without blocking delivery
      void ensureSenderMemberOnSend(cleanSender);
      void pruneOldUnpinnedMessages();
    } catch (err) {
      if (isMountedRef.current) {
        const offlineNow = isLikelyNetworkError(err);
        setHasNetworkError(offlineNow);
        setErrorText(
          offlineNow
            ? 'You appear to be offline. Message not sent — check your connection.'
            : err instanceof Error
              ? err.message
              : 'Failed to encrypt and send message.'
        );
      }
    } finally {
      if (isMountedRef.current) {
        setIsSending(false);
      }
    }
  };

  const pruneOldUnpinnedMessages = async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    try {
      const { data, error } = await supabase
        .from('messages')
        .select('id')
        .eq('room', room)
        .or('is_pinned.is.null,is_pinned.eq.false')
        .order('created_at', { ascending: false })
        .range(MAX_STORED_MESSAGES, MAX_STORED_MESSAGES + 49);

      if (error || !Array.isArray(data) || data.length === 0) return;

      const overflowIds = data.map((row) => (row as { id: string | number }).id);
      await supabase
        .from('messages')
        .delete()
        .eq('room', room)
        .or('is_pinned.is.null,is_pinned.eq.false')
        .in('id', overflowIds);
    } catch {
      // Non-critical background retention cleanup
    }
  };

  const jumpToMessageById = (targetIdStr: string) => {
    if (!targetIdStr) return;
    const targetEl = messageElementRefs.current.get(targetIdStr);
    if (!targetEl) return;
    targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (highlightTimeoutRef.current !== null) {
      window.clearTimeout(highlightTimeoutRef.current);
    }
    setHighlightedMsgId(null);
    window.requestAnimationFrame(() => {
      setHighlightedMsgId(targetIdStr);
      highlightTimeoutRef.current = window.setTimeout(() => {
        setHighlightedMsgId((prev) => (prev === targetIdStr ? null : prev));
        highlightTimeoutRef.current = null;
      }, 1800);
    });
  };

  const handleTogglePinMessage = async (msg: ChatMessage) => {
    const msgIdStr = String(msg.id);
    if (pinningMsgId) return;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsBrowserOnline(false);
      setHasNetworkError(true);
      setErrorText('You are offline. Reconnect to pin or unpin messages.');
      return;
    }

    const nextPinned = !Boolean(msg.is_pinned);
    setPinningMsgId(msgIdStr);
    setErrorText(null);

    try {
      const { data, error } = await supabase
        .from('messages')
        .update({ is_pinned: nextPinned })
        .eq('id', msg.id)
        .eq('room', room)
        .select(MESSAGE_SELECT_COLUMNS)
        .single();

      if (!isMountedRef.current) return;

      if (error) {
        const offlineNow = isLikelyNetworkError(error);
        setHasNetworkError(offlineNow);
        setErrorText(
          offlineNow
            ? 'You are offline. Reconnect to pin or unpin messages.'
            : error.message || 'Unable to update pin status.'
        );
        return;
      }

      if (data) {
        const decoded = await decodeChatMessage(data as ChatMessage);
        if (!isMountedRef.current) return;
        setMessages((prev) =>
          capLatestMessages(
            prev.map((item) => (String(item.id) === msgIdStr ? decoded : item))
          )
        );
      } else {
        setMessages((prev) =>
          capLatestMessages(
            prev.map((item) =>
              String(item.id) === msgIdStr ? { ...item, is_pinned: nextPinned } : item
            )
          )
        );
      }
    } catch (err) {
      if (isMountedRef.current) {
        setErrorText(
          isLikelyNetworkError(err)
            ? 'You are offline. Reconnect to pin or unpin messages.'
            : err instanceof Error
              ? err.message
              : 'Unable to update pin status.'
        );
      }
    } finally {
      if (isMountedRef.current) {
        setPinningMsgId(null);
      }
    }
  };

  const pinnedMessages = useMemo(
    () => messages.filter((msg) => Boolean(msg.is_pinned)),
    [messages]
  );
  const unpinnedMessageCount = useMemo(
    () => countUnpinnedMessages(messages),
    [messages]
  );

  const trimmedName = displayName.trim();
  const isCurrentNameAdmin = trimmedName.toLowerCase() === ADMIN_USERNAME;
  const isAdmin = isCurrentNameAdmin || isAdminGranted;
  const showAdminControls = isAdmin && isAdminEnabled;

  const clearAdminSelectionAndConfirms = () => {
    setIsSelectMode(false);
    setSelectedMessageIds(new Set());
    setConfirmDeleteMsgId(null);
    setConfirmClearAllMessages(false);
    setConfirmRemoveKey(null);
    setConfirmResetMembers(false);
  };

  useEffect(() => {
    if (isCurrentNameAdmin) {
      persistAdminStatus(clientId, true);
      setIsAdminGranted(true);
    }
  }, [clientId, isCurrentNameAdmin]);

  useEffect(() => {
    if (!isAdmin) {
      setIsAdminEnabled(false);
      clearAdminSelectionAndConfirms();
    }
  }, [isAdmin]);

  const handleToggleAdminMode = () => {
    if (!isAdmin) return;
    setIsAdminEnabled((prev) => {
      const next = !prev;
      if (!next) {
        clearAdminSelectionAndConfirms();
      }
      return next;
    });
  };

  const currentMember = useMemo(() => {
    const byClientId = roomMembers.find(
      (m) => normalizeClientId(m.client_id) === clientId
    );
    if (byClientId) return byClientId;
    if (!trimmedName) return null;
    const lower = trimmedName.toLowerCase();
    return (
      roomMembers.find(
        (m) =>
          !normalizeClientId(m.client_id) &&
          m.member_name.trim().toLowerCase() === lower
      ) ?? null
    );
  }, [clientId, roomMembers, trimmedName]);

  const memberColorMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const member of roomMembers) {
      map.set(member.member_name.trim().toLowerCase(), getColorHex(member.color_id));
    }
    return map;
  }, [roomMembers]);

  const memberColorByClientIdMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const member of roomMembers) {
      const mClientId = normalizeClientId(member.client_id);
      if (mClientId) {
        map.set(mClientId, getColorHex(member.color_id));
      }
    }
    return map;
  }, [roomMembers]);

  const memberNameByClientIdMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const member of roomMembers) {
      const mClientId = normalizeClientId(member.client_id);
      if (mClientId && member.member_name.trim()) {
        map.set(mClientId, member.member_name.trim());
      }
    }
    return map;
  }, [roomMembers]);

  const colorOwnerMap = useMemo(() => {
    const map = new Map<string, RoomMember>();
    for (const member of roomMembers) {
      map.set(member.color_id, member);
    }
    return map;
  }, [roomMembers]);

  const seenReadersByMessageId = useMemo(() => {
    const result = new Map<string, MessageRead[]>();
    if (messages.length === 0 || roomReads.length === 0) return result;

    const msgIndexById = new Map<string, number>();
    const maxSentIdxByIdentity = new Map<string, number>();
    const selfLower = trimmedName.toLowerCase();

    messages.forEach((msg, idx) => {
      const msgIdStr = String(msg.id);
      msgIndexById.set(msgIdStr, idx);
      const msgClientId = normalizeClientId(msg.client_id);
      const senderIdentity = msgClientId ?? msg.sender.trim().toLowerCase();
      if (senderIdentity) {
        maxSentIdxByIdentity.set(senderIdentity, idx);
      }
    });

    const bestByReader = new Map<
      string,
      { msgIdStr: string; msgIdx: number; seenMs: number; read: MessageRead }
    >();

    for (const read of roomReads) {
      const msgIdStr = String(read.message_id);
      const msgIdx = msgIndexById.get(msgIdStr);
      if (msgIdx === undefined) continue;

      const msg = messages[msgIdx];
      const msgClientId = normalizeClientId(msg.client_id);
      const readClientId = normalizeClientId(read.client_id);
      const readNameLower = read.reader.trim().toLowerCase();
      const msgSenderLower = msg.sender.trim().toLowerCase();

      const isSelfRead = readClientId
        ? readClientId === clientId
        : Boolean(selfLower) && readNameLower === selfLower;
      if (isSelfRead) continue;

      const isSenderRead =
        msgClientId && readClientId
          ? readClientId === msgClientId
          : Boolean(readNameLower) && readNameLower === msgSenderLower;
      if (isSenderRead) continue;

      const readerIdentity = readClientId ?? readNameLower;
      if (!readerIdentity) continue;

      const maxSentIdx = maxSentIdxByIdentity.get(readerIdentity);
      if (maxSentIdx !== undefined && maxSentIdx > msgIdx) {
        continue;
      }

      const seenMsRaw = new Date(read.seen_at).getTime();
      const seenMs = Number.isNaN(seenMsRaw) ? 0 : seenMsRaw;

      const prevBest = bestByReader.get(readerIdentity);
      if (
        !prevBest ||
        msgIdx > prevBest.msgIdx ||
        (msgIdx === prevBest.msgIdx && seenMs >= prevBest.seenMs)
      ) {
        bestByReader.set(readerIdentity, {
          msgIdStr,
          msgIdx,
          seenMs,
          read,
        });
      }
    }

    for (const entry of bestByReader.values()) {
      const list = result.get(entry.msgIdStr);
      if (list) {
        list.push(entry.read);
      } else {
        result.set(entry.msgIdStr, [entry.read]);
      }
    }

    for (const [msgIdStr, list] of result.entries()) {
      list.sort((a, b) => {
        const ta = new Date(a.seen_at).getTime();
        const tb = new Date(b.seen_at).getTime();
        return (Number.isNaN(ta) ? 0 : ta) - (Number.isNaN(tb) ? 0 : tb);
      });
      result.set(msgIdStr, list);
    }

    return result;
  }, [clientId, messages, roomReads, trimmedName]);

  const onlineRoomMembers = useMemo(
    () =>
      roomMembers.filter((member) => {
        const mClientId = normalizeClientId(member.client_id);
        return mClientId
          ? onlineClientIds.has(mClientId)
          : onlineUsers.has(member.member_name.trim().toLowerCase());
      }),
    [onlineClientIds, onlineUsers, roomMembers]
  );

  const onlineCount = Math.max(
    onlineRoomMembers.length,
    onlineClientIds.size || onlineUsers.size
  );

  const handleRefreshRoom = async () => {
    if (isRefreshing) return;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsBrowserOnline(false);
      setHasNetworkError(true);
      setRealtimeStatus('CLOSED');
      setErrorText('You are offline. Reconnect to refresh the room.');
      return;
    }

    setIsRefreshing(true);
    setErrorText(null);
    lastMarkedKeyRef.current = null;

    try {
      const [unpinnedRes, pinnedRes, membersRes] = await Promise.all([
        supabase
          .from('messages')
          .select(MESSAGE_SELECT_COLUMNS)
          .eq('room', room)
          .or('is_pinned.is.null,is_pinned.eq.false')
          .order('created_at', { ascending: false })
          .limit(PAGE_SIZE + 1),
        supabase
          .from('messages')
          .select(MESSAGE_SELECT_COLUMNS)
          .eq('room', room)
          .eq('is_pinned', true)
          .order('created_at', { ascending: true }),
        supabase
          .from('room_members')
          .select('id, room, member_name, color_id, updated_at, client_id')
          .eq('room', room)
          .order('id', { ascending: true }),
      ]);

      if (!isMountedRef.current) return;

      if (unpinnedRes.error) {
        const offlineNow = isLikelyNetworkError(unpinnedRes.error);
        setHasNetworkError(offlineNow);
        setErrorText(
          offlineNow
            ? 'Unable to reach the server. Check your internet connection.'
            : unpinnedRes.error.message || 'Unable to refresh messages.'
        );
        return;
      }

      setHasNetworkError(false);

      const unpinnedRows = Array.isArray(unpinnedRes.data)
        ? (unpinnedRes.data as ChatMessage[])
        : [];
      const pinnedRows =
        !pinnedRes.error && Array.isArray(pinnedRes.data)
          ? (pinnedRes.data as ChatMessage[])
          : [];

      const moreAvailable = unpinnedRows.length > PAGE_SIZE;
      const latestPageChronological = unpinnedRows.slice(0, PAGE_SIZE).reverse();

      const [decodedUnpinned, decodedPinned] = await Promise.all([
        Promise.all(latestPageChronological.map((row) => decodeChatMessage(row))),
        Promise.all(pinnedRows.map((row) => decodeChatMessage(row))),
      ]);

      if (!isMountedRef.current) return;

      const combined = capLatestMessages([...decodedPinned, ...decodedUnpinned]);
      knownMessageIdsRef.current = new Set(combined.map((item) => String(item.id)));
      prependScrollSnapshotRef.current = null;
      hasLoadedOnceRef.current = true;
      setMessages(combined);
      setHasMore(
        moreAvailable && countUnpinnedMessages(combined) < MAX_STORED_MESSAGES
      );

      if (!membersRes.error && Array.isArray(membersRes.data)) {
        setRoomMembers(deduplicateMembers(membersRes.data as RoomMember[]));
        setRoomMembersLoaded(true);
      }

      const freshIds = combined.map((item) => String(item.id));
      if (freshIds.length === 0) {
        setRoomReads([]);
      } else {
        const { data: readsData, error: readsError } = await supabase
          .from('message_reads')
          .select('message_id, room, reader, seen_at, client_id')
          .eq('room', room)
          .in('message_id', freshIds)
          .order('seen_at', { ascending: true });

        if (isMountedRef.current && !readsError && Array.isArray(readsData)) {
          let freshReads: MessageRead[] = [];
          for (const row of readsData) {
            freshReads = upsertReadInList(
              freshReads,
              normalizeMessageRead(
                row as {
                  message_id: string | number;
                  room: string;
                  reader: string;
                  seen_at: string;
                  client_id?: string | null;
                }
              )
            );
          }
          setRoomReads(freshReads);
        }
      }

      setVisibilityTick((prev) => prev + 1);
      skipNextInitialFetchRef.current = true;
      setReconnectTick((prev) => prev + 1);
    } catch (err) {
      if (isMountedRef.current) {
        setHasNetworkError(true);
        setErrorText(
          isLikelyNetworkError(err)
            ? 'You are offline. Room could not be refreshed.'
            : 'Unable to refresh room right now.'
        );
      }
    } finally {
      if (isMountedRef.current) {
        setIsRefreshing(false);
      }
    }
  };

  const fetchLatestRoomMembers = async (): Promise<RoomMember[]> => {
    try {
      const { data, error } = await supabase
        .from('room_members')
        .select('id, room, member_name, color_id, updated_at, client_id')
        .eq('room', room)
        .order('id', { ascending: true });

      if (!isMountedRef.current || error || !Array.isArray(data)) {
        return roomMembersRef.current;
      }

      const fresh = deduplicateMembers(data as RoomMember[]);
      setRoomMembers(fresh);
      setRoomMembersLoaded(true);
      return fresh;
    } catch {
      return roomMembersRef.current;
    }
  };

  const isMemberOnlineInPresence = (member: RoomMember): boolean => {
    const mClientId = normalizeClientId(member.client_id);
    if (mClientId) {
      return onlineClientIds.has(mClientId);
    }
    return onlineUsers.has(member.member_name.trim().toLowerCase());
  };

  const isReclaimableOfflineOrStale = (member: RoomMember): boolean => {
    const mClientId = normalizeClientId(member.client_id);
    if (mClientId === clientId) return false;
    if (presenceSubscribedRef.current) {
      return !isMemberOnlineInPresence(member);
    }
    if (!mClientId) return true;
    const updatedMs = new Date(member.updated_at).getTime();
    return !Number.isNaN(updatedMs) && Date.now() - updatedMs > 5 * 60 * 1000;
  };

  const updateMemberRowInDb = async (
    target: RoomMember,
    nextName: string
  ): Promise<{ data: RoomMember | null; error: { code?: string; message?: string } | null }> => {
    const updateQuery = supabase.from('room_members').update({
      member_name: nextName,
      client_id: clientId,
      updated_at: new Date().toISOString(),
    });
    const targetClientId = normalizeClientId(target.client_id);
    const { data, error } = await (target.id != null
      ? updateQuery.eq('id', target.id)
      : targetClientId
        ? updateQuery.eq('room', room).eq('client_id', targetClientId)
        : updateQuery.eq('room', room).eq('member_name', target.member_name)
    )
      .select('id, room, member_name, color_id, updated_at, client_id')
      .single();

    return {
      data: (data as RoomMember | null) ?? null,
      error: error ? { code: error.code, message: error.message } : null,
    };
  };

  const deleteMemberRowInDb = async (target: RoomMember): Promise<void> => {
    const targetClientId = normalizeClientId(target.client_id);
    if (target.id != null) {
      await supabase.from('room_members').delete().eq('id', target.id);
      return;
    }
    if (targetClientId) {
      await supabase
        .from('room_members')
        .delete()
        .eq('room', room)
        .eq('client_id', targetClientId);
      return;
    }
    await supabase
      .from('room_members')
      .delete()
      .eq('room', room)
      .eq('member_name', target.member_name);
  };

  const ensureSenderMemberOnSend = async (senderName: string) => {
    const clean = senderName.trim();
    if (!clean) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;

    try {
      let snapshot = roomMembersLoaded
        ? roomMembersRef.current
        : await fetchLatestRoomMembers();

      for (let attempt = 0; attempt < 2; attempt++) {
        const existingByClient = snapshot.find(
          (m) => normalizeClientId(m.client_id) === clientId
        );
        if (existingByClient) {
          if (existingByClient.member_name.trim() !== clean) {
            const { data } = await updateMemberRowInDb(existingByClient, clean);
            if (data && isMountedRef.current) {
              setRoomMembers((prev) => upsertMemberInList(prev, data));
            }
          }
          return;
        }

        const existingLegacy = snapshot.find(
          (m) =>
            !normalizeClientId(m.client_id) &&
            m.member_name.trim().toLowerCase() === clean.toLowerCase()
        );
        if (existingLegacy) {
          const { data, error } = await updateMemberRowInDb(existingLegacy, clean);
          if (!isMountedRef.current) return;
          if (!error) {
            if (data) {
              setRoomMembers((prev) => upsertMemberInList(prev, data));
            }
            return;
          }
          if (isUniqueViolationError(error)) {
            snapshot = await fetchLatestRoomMembers();
            continue;
          }
        }

        const takenColors = new Set(snapshot.map((m) => m.color_id));
        const firstFreeColor = ROOM_COLORS.find((c) => !takenColors.has(c.id));
        if (!firstFreeColor) {
          // All 5 unique colors are already claimed; skip without blocking chat
          return;
        }

        const { data, error } = await supabase
          .from('room_members')
          .insert({
            room,
            member_name: clean,
            color_id: firstFreeColor.id,
            updated_at: new Date().toISOString(),
            client_id: clientId,
          })
          .select('id, room, member_name, color_id, updated_at, client_id')
          .single();

        if (!isMountedRef.current) return;

        if (!error) {
          if (data) {
            setRoomMembers((prev) => upsertMemberInList(prev, data as RoomMember));
          }
          return;
        }

        if (isUniqueViolationError(error)) {
          snapshot = await fetchLatestRoomMembers();
          continue;
        }

        return;
      }
    } catch {
      // Never block or fail message sending on non-critical room_members errors
    }
  };

  // Auto-claim first untaken color when a returning or newly joined user has a displayName not yet in room_members
  useEffect(() => {
    if (!roomMembersLoaded || !trimmedName || currentMember) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;

    const claimKey = `${room}:${clientId}:${trimmedName.toLowerCase()}`;
    if (autoClaimedNameRef.current === claimKey) return;
    autoClaimedNameRef.current = claimKey;

    let isMounted = true;

    async function ensureMemberRegistered() {
      let snapshot = roomMembers;

      try {
        for (let attempt = 0; attempt < 3; attempt++) {
          const existingByClient = snapshot.find(
            (m) => normalizeClientId(m.client_id) === clientId
          );
          if (existingByClient) return;

          const existingLegacy = snapshot.find(
            (m) =>
              !normalizeClientId(m.client_id) &&
              m.member_name.trim().toLowerCase() === trimmedName.toLowerCase()
          );
          if (existingLegacy) {
            const { data, error } = await updateMemberRowInDb(existingLegacy, trimmedName);
            if (!isMounted) return;
            if (!error) {
              if (data) {
                setRoomMembers((prev) => upsertMemberInList(prev, data));
              }
              return;
            }
            if (isUniqueViolationError(error)) {
              snapshot = await fetchLatestRoomMembers();
              continue;
            }
          }

          const takenColors = new Set(snapshot.map((m) => m.color_id));
          const firstFreeColor = ROOM_COLORS.find((c) => !takenColors.has(c.id));
          if (!firstFreeColor) return;

          const { data, error } = await supabase
            .from('room_members')
            .insert({
              room,
              member_name: trimmedName,
              color_id: firstFreeColor.id,
              updated_at: new Date().toISOString(),
              client_id: clientId,
            })
            .select('id, room, member_name, color_id, updated_at, client_id')
            .single();

          if (!isMounted) return;

          if (!error) {
            if (data) {
              setRoomMembers((prev) => upsertMemberInList(prev, data as RoomMember));
            }
            return;
          }

          if (isUniqueViolationError(error)) {
            snapshot = await fetchLatestRoomMembers();
            continue;
          }

          return;
        }
      } catch {
        // Ignore offline errors during auto-registration
      }
    }

    void ensureMemberRegistered();

    return () => {
      isMounted = false;
    };
  }, [clientId, currentMember, room, roomMembers, roomMembersLoaded, trimmedName]);

  const handleSaveName = async () => {
    if (isSavingName) return;

    const candidate = draftName.trim();
    if (!candidate) {
      setErrorText('Enter a display name.');
      return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsBrowserOnline(false);
      setHasNetworkError(true);
      setErrorText('You are offline. Reconnect to save your display name.');
      return;
    }

    if (
      candidate === trimmedName &&
      currentMember &&
      currentMember.member_name.trim() === candidate &&
      normalizeClientId(currentMember.client_id) === clientId
    ) {
      setIsEditingName(false);
      setErrorText(null);
      messageInputRef.current?.focus();
      return;
    }

    setIsSavingName(true);
    setErrorText(null);

    try {
      const promoteAdminIfAuthorized = () => {
        if (
          isCurrentNameAdmin ||
          isAdminGranted ||
          candidate.toLowerCase() === ADMIN_USERNAME
        ) {
          persistAdminStatus(clientId, true);
          setIsAdminGranted(true);
        }
      };

      let membersSnapshot = await fetchLatestRoomMembers();
      const candidateLower = candidate.toLowerCase();

      for (let attempt = 0; attempt < 2; attempt++) {
        const ownRowsByClient = membersSnapshot.filter(
          (m) => normalizeClientId(m.client_id) === clientId
        );
        const existingOwnByClient = ownRowsByClient[0] ?? null;
        const extraOwnDuplicates = ownRowsByClient.slice(1);

        const existingOwnLegacy =
          !existingOwnByClient && trimmedName
            ? membersSnapshot.find(
                (m) =>
                  !normalizeClientId(m.client_id) &&
                  m.member_name.trim().toLowerCase() === trimmedName.toLowerCase()
              ) ?? null
            : null;

        const targetOwnRow = existingOwnByClient ?? existingOwnLegacy ?? currentMember;

        const staleSameNameRows = membersSnapshot.filter((m) => {
          if (
            targetOwnRow &&
            ((m.id != null && targetOwnRow.id != null && m.id === targetOwnRow.id) ||
              m === targetOwnRow)
          ) {
            return false;
          }
          const mClientId = normalizeClientId(m.client_id);
          if (mClientId === clientId) return false;
          if (m.member_name.trim().toLowerCase() !== candidateLower) return false;
          return isReclaimableOfflineOrStale(m);
        });

        if (targetOwnRow) {
          // Clean up any stale/offline orphaned rows with the target name or duplicate client rows
          const rowsToRemove = [...extraOwnDuplicates, ...staleSameNameRows];
          for (const orphan of rowsToRemove) {
            await deleteMemberRowInDb(orphan);
          }

          const { data, error } = await updateMemberRowInDb(targetOwnRow, candidate);
          if (!isMountedRef.current) return;

          if (error) {
            if (isUniqueViolationError(error)) {
              membersSnapshot = await fetchLatestRoomMembers();
              continue;
            }
            setErrorText(error.message || 'Unable to update display name.');
            return;
          }

          if (data) {
            const removedIds = new Set(
              rowsToRemove.map((r) => r.id).filter((id): id is number => id != null)
            );
            const removedClientIds = new Set(
              rowsToRemove
                .map((r) => normalizeClientId(r.client_id))
                .filter((cid): cid is string => cid != null)
            );
            setRoomMembers((prev) =>
              upsertMemberInList(
                prev.filter((m) => {
                  if (m.id != null && removedIds.has(m.id)) return false;
                  const mClientId = normalizeClientId(m.client_id);
                  if (mClientId && removedClientIds.has(mClientId)) return false;
                  return true;
                }),
                data
              )
            );
          }

          promoteAdminIfAuthorized();
          setDisplayName(candidate);
          setDraftName(candidate);
          setIsEditingName(false);
          messageInputRef.current?.focus();
          return;
        }

        // No existing row for this clientId: reclaim an offline/stale row with the target name if present
        if (staleSameNameRows.length > 0) {
          const reclaimTarget = staleSameNameRows[0];
          const extraStaleRows = staleSameNameRows.slice(1);
          for (const orphan of extraStaleRows) {
            await deleteMemberRowInDb(orphan);
          }

          const { data, error } = await updateMemberRowInDb(reclaimTarget, candidate);
          if (!isMountedRef.current) return;

          if (error) {
            if (isUniqueViolationError(error)) {
              membersSnapshot = await fetchLatestRoomMembers();
              continue;
            }
            setErrorText(error.message || 'Unable to reclaim display name.');
            return;
          }

          if (data) {
            const removedIds = new Set(
              extraStaleRows.map((r) => r.id).filter((id): id is number => id != null)
            );
            const removedClientIds = new Set(
              extraStaleRows
                .map((r) => normalizeClientId(r.client_id))
                .filter((cid): cid is string => cid != null)
            );
            setRoomMembers((prev) =>
              upsertMemberInList(
                prev.filter((m) => {
                  if (m.id != null && removedIds.has(m.id)) return false;
                  const mClientId = normalizeClientId(m.client_id);
                  if (mClientId && removedClientIds.has(mClientId)) return false;
                  return true;
                }),
                data
              )
            );
          }

          promoteAdminIfAuthorized();
          setDisplayName(candidate);
          setDraftName(candidate);
          setIsEditingName(false);
          messageInputRef.current?.focus();
          return;
        }

        const takenColors = new Set(membersSnapshot.map((m) => m.color_id));
        const freeColor = ROOM_COLORS.find((c) => !takenColors.has(c.id));
        if (!freeColor) {
          // All 5 colors are taken; still save displayName so the user can chat and keep admin rights
          promoteAdminIfAuthorized();
          setDisplayName(candidate);
          setDraftName(candidate);
          setIsEditingName(false);
          messageInputRef.current?.focus();
          return;
        }

        const { data, error } = await supabase
          .from('room_members')
          .insert({
            room,
            member_name: candidate,
            color_id: freeColor.id,
            updated_at: new Date().toISOString(),
            client_id: clientId,
          })
          .select('id, room, member_name, color_id, updated_at, client_id')
          .single();

        if (!isMountedRef.current) return;

        if (!error) {
          if (data) {
            setRoomMembers((prev) => upsertMemberInList(prev, data as RoomMember));
          }
          promoteAdminIfAuthorized();
          setDisplayName(candidate);
          setDraftName(candidate);
          setIsEditingName(false);
          messageInputRef.current?.focus();
          return;
        }

        if (isUniqueViolationError(error)) {
          membersSnapshot = await fetchLatestRoomMembers();
          continue;
        }

        setErrorText(error.message || 'Unable to save display name.');
        return;
      }

      // Fallback: save local display name so user is not blocked if room_members is full
      promoteAdminIfAuthorized();
      setDisplayName(candidate);
      setDraftName(candidate);
      setIsEditingName(false);
      messageInputRef.current?.focus();
    } catch (err) {
      if (isMountedRef.current) {
        setErrorText(
          isLikelyNetworkError(err)
            ? 'You are offline. Reconnect to save your display name.'
            : err instanceof Error
              ? err.message
              : 'Unable to save display name.'
        );
      }
    } finally {
      if (isMountedRef.current) {
        setIsSavingName(false);
      }
    }
  };

  const handleSelectColor = async (colorId: string) => {
    if (isUpdatingColor) return;

    const effectiveTarget = currentMember;
    const effectiveName = trimmedName || draftName.trim();

    if (!effectiveTarget) {
      if (!effectiveName) {
        setErrorText('Set a display name before choosing a color.');
        setIsEditingName(true);
        setTimeout(() => nameInputRef.current?.focus(), 0);
        return;
      }

      const owner = colorOwnerMap.get(colorId);
      if (owner) {
        const ownerClientId = normalizeClientId(owner.client_id);
        if (ownerClientId !== clientId) return;
      }
    } else {
      const targetClientId = normalizeClientId(effectiveTarget.client_id);
      const targetKey = effectiveTarget.member_name.trim().toLowerCase();
      const owner = colorOwnerMap.get(colorId);
      if (owner) {
        const ownerClientId = normalizeClientId(owner.client_id);
        const ownedByTarget =
          targetClientId || ownerClientId
            ? ownerClientId === targetClientId
            : owner.member_name.trim().toLowerCase() === targetKey;
        if (!ownedByTarget) return;
      }
      if (effectiveTarget.color_id === colorId) return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsBrowserOnline(false);
      setHasNetworkError(true);
      setErrorText('You are offline. Reconnect to change colors.');
      return;
    }

    setIsUpdatingColor(true);
    setErrorText(null);

    try {
      const result = effectiveTarget
        ? await (effectiveTarget.id != null
            ? supabase
                .from('room_members')
                .update({
                  color_id: colorId,
                  updated_at: new Date().toISOString(),
                  ...(!normalizeClientId(effectiveTarget.client_id)
                    ? { client_id: clientId }
                    : {}),
                })
                .eq('id', effectiveTarget.id)
            : normalizeClientId(effectiveTarget.client_id)
              ? supabase
                  .from('room_members')
                  .update({
                    color_id: colorId,
                    updated_at: new Date().toISOString(),
                  })
                  .eq('room', room)
                  .eq('client_id', normalizeClientId(effectiveTarget.client_id) as string)
              : supabase
                  .from('room_members')
                  .update({
                    color_id: colorId,
                    updated_at: new Date().toISOString(),
                    client_id: clientId,
                  })
                  .eq('room', room)
                  .eq('member_name', effectiveTarget.member_name)
          )
            .select('id, room, member_name, color_id, updated_at, client_id')
            .single()
        : await supabase
            .from('room_members')
            .insert({
              room,
              member_name: effectiveName,
              color_id: colorId,
              updated_at: new Date().toISOString(),
              client_id: clientId,
            })
            .select('id, room, member_name, color_id, updated_at, client_id')
            .single();

      if (!isMountedRef.current) return;

      if (result.error) {
        if (isUniqueViolationError(result.error)) {
          await fetchLatestRoomMembers();
          setErrorText('That color was just taken by someone else. Please pick another available color.');
          return;
        }
        setErrorText(result.error.message || 'Unable to update color.');
        return;
      }

      if (result.data) {
        setRoomMembers((prev) => upsertMemberInList(prev, result.data as RoomMember));
      }
      if (!trimmedName && effectiveName) {
        setDisplayName(effectiveName);
        setDraftName(effectiveName);
      }
    } catch (err) {
      if (isMountedRef.current) {
        setErrorText(
          isLikelyNetworkError(err)
            ? 'You are offline. Reconnect to change colors.'
            : err instanceof Error
              ? err.message
              : 'Unable to update color.'
        );
      }
    } finally {
      if (isMountedRef.current) {
        setIsUpdatingColor(false);
      }
    }
  };

  const handleRemoveMember = async (member: RoomMember) => {
    if (!showAdminControls) return;
    const memberClientId = normalizeClientId(member.client_id);
    const memberKey = memberClientId ?? member.member_name.trim().toLowerCase();
    if (removingMemberKey || isResettingMembers) return;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsBrowserOnline(false);
      setHasNetworkError(true);
      setErrorText('You are offline. Reconnect to remove a member.');
      return;
    }

    setRemovingMemberKey(memberKey);
    setErrorText(null);

    try {
      const delQuery = supabase.from('room_members').delete();
      const { error } = await (member.id != null
        ? delQuery.eq('id', member.id)
        : memberClientId
          ? delQuery.eq('room', room).eq('client_id', memberClientId)
          : delQuery.eq('room', room).eq('member_name', member.member_name));

      if (!isMountedRef.current) return;

      if (error) {
        const offlineNow = isLikelyNetworkError(error);
        setHasNetworkError(offlineNow);
        setErrorText(
          offlineNow
            ? 'You are offline. Reconnect to remove a member.'
            : error.message || 'Unable to remove member.'
        );
        return;
      }

      setRoomMembers((prev) =>
        prev.filter((m) => {
          if (member.id != null && m.id != null) {
            return m.id !== member.id;
          }
          const mClientId = normalizeClientId(m.client_id);
          if (memberClientId || mClientId) {
            return mClientId !== memberClientId;
          }
          return m.member_name.trim().toLowerCase() !== member.member_name.trim().toLowerCase();
        })
      );
      setConfirmRemoveKey((prev) => (prev === memberKey ? null : prev));
    } catch (err) {
      if (isMountedRef.current) {
        setErrorText(
          isLikelyNetworkError(err)
            ? 'You are offline. Reconnect to remove a member.'
            : err instanceof Error
              ? err.message
              : 'Unable to remove member.'
        );
      }
    } finally {
      if (isMountedRef.current) {
        setRemovingMemberKey(null);
      }
    }
  };

  const handleResetMembers = async () => {
    if (!showAdminControls) return;
    if (isResettingMembers || removingMemberKey) return;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsBrowserOnline(false);
      setHasNetworkError(true);
      setErrorText('You are offline. Reconnect to reset the member list.');
      return;
    }

    setIsResettingMembers(true);
    setErrorText(null);

    try {
      const { error } = await supabase
        .from('room_members')
        .delete()
        .eq('room', room);

      if (!isMountedRef.current) return;

      if (error) {
        const offlineNow = isLikelyNetworkError(error);
        setHasNetworkError(offlineNow);
        setErrorText(
          offlineNow
            ? 'You are offline. Reconnect to reset the member list.'
            : error.message || 'Unable to reset member list.'
        );
        return;
      }

      setRoomMembers([]);
      setConfirmRemoveKey(null);
      setConfirmResetMembers(false);
    } catch (err) {
      if (isMountedRef.current) {
        setErrorText(
          isLikelyNetworkError(err)
            ? 'You are offline. Reconnect to reset the member list.'
            : err instanceof Error
              ? err.message
              : 'Unable to reset member list.'
        );
      }
    } finally {
      if (isMountedRef.current) {
        setIsResettingMembers(false);
      }
    }
  };

  const handleDeleteMessage = async (msg: ChatMessage) => {
    if (!showAdminControls) return;
    const msgIdStr = String(msg.id);
    if (deletingMsgId || isDeletingSelected || isClearingAllMessages) return;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsBrowserOnline(false);
      setHasNetworkError(true);
      setErrorText('You are offline. Reconnect to delete messages.');
      return;
    }

    setDeletingMsgId(msgIdStr);
    setErrorText(null);

    try {
      const { error } = await supabase
        .from('messages')
        .delete()
        .eq('id', msg.id);

      if (!isMountedRef.current) return;

      if (error) {
        const offlineNow = isLikelyNetworkError(error);
        setHasNetworkError(offlineNow);
        setErrorText(
          offlineNow
            ? 'You are offline. Reconnect to delete messages.'
            : error.message || 'Unable to delete message.'
        );
        return;
      }

      try {
        await supabase
          .from('message_reads')
          .delete()
          .eq('room', room)
          .eq('message_id', msgIdStr);
      } catch {
        // Non-critical cleanup if no read rows exist
      }

      if (!isMountedRef.current) return;

      knownMessageIdsRef.current.delete(msgIdStr);
      setDeletedMessageIds((prev) => {
        if (prev.has(msgIdStr)) return prev;
        const next = new Set(prev);
        next.add(msgIdStr);
        return next;
      });
      setMessages((prev) => prev.filter((item) => String(item.id) !== msgIdStr));
      setRoomReads((prev) => prev.filter((read) => String(read.message_id) !== msgIdStr));
      setExpandedSeenMsgId((prev) => (prev === msgIdStr ? null : prev));
      setConfirmDeleteMsgId((prev) => (prev === msgIdStr ? null : prev));
      setReplyingTo((prev) => (prev && prev.id === msgIdStr ? null : prev));
      setSelectedMessageIds((prev) => {
        if (!prev.has(msgIdStr)) return prev;
        const next = new Set(prev);
        next.delete(msgIdStr);
        return next;
      });
    } catch (err) {
      if (isMountedRef.current) {
        setErrorText(
          isLikelyNetworkError(err)
            ? 'You are offline. Reconnect to delete messages.'
            : err instanceof Error
              ? err.message
              : 'Unable to delete message.'
        );
      }
    } finally {
      if (isMountedRef.current) {
        setDeletingMsgId(null);
      }
    }
  };

  const handleToggleSelectMessage = (msgIdStr: string) => {
    if (!showAdminControls || !isSelectMode || isDeletingSelected || isClearingAllMessages) return;
    setSelectedMessageIds((prev) => {
      const next = new Set(prev);
      if (next.has(msgIdStr)) {
        next.delete(msgIdStr);
      } else {
        next.add(msgIdStr);
      }
      return next;
    });
  };

  const handleDeleteSelectedMessages = async () => {
    if (!showAdminControls || isDeletingSelected || isClearingAllMessages) return;
    const targets = messages.filter((m) => selectedMessageIds.has(String(m.id)));
    if (targets.length === 0) return;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsBrowserOnline(false);
      setHasNetworkError(true);
      setErrorText('You are offline. Reconnect to delete selected messages.');
      return;
    }

    setIsDeletingSelected(true);
    setErrorText(null);

    const targetRawIds = targets.map((m) => m.id);
    const targetIdStrings = targets.map((m) => String(m.id));
    const deletedSet = new Set(targetIdStrings);

    try {
      const { error } = await supabase
        .from('messages')
        .delete()
        .eq('room', room)
        .in('id', targetRawIds);

      if (!isMountedRef.current) return;

      if (error) {
        const offlineNow = isLikelyNetworkError(error);
        setHasNetworkError(offlineNow);
        setErrorText(
          offlineNow
            ? 'You are offline. Reconnect to delete selected messages.'
            : error.message || 'Unable to delete selected messages.'
        );
        return;
      }

      try {
        await supabase
          .from('message_reads')
          .delete()
          .eq('room', room)
          .in('message_id', targetIdStrings);
      } catch {
        // Non-critical cleanup if no read rows exist
      }

      if (!isMountedRef.current) return;

      for (const idStr of targetIdStrings) {
        knownMessageIdsRef.current.delete(idStr);
      }
      setDeletedMessageIds((prev) => {
        const next = new Set(prev);
        for (const idStr of targetIdStrings) {
          next.add(idStr);
        }
        return next;
      });
      setMessages((prev) => prev.filter((item) => !deletedSet.has(String(item.id))));
      setRoomReads((prev) =>
        prev.filter((read) => !deletedSet.has(String(read.message_id)))
      );
      setExpandedSeenMsgId((prev) => (prev && deletedSet.has(prev) ? null : prev));
      setSelectedMessageIds(new Set());
      setIsSelectMode(false);
      setConfirmDeleteMsgId(null);
      setReplyingTo((prev) => (prev && deletedSet.has(prev.id) ? null : prev));
    } catch (err) {
      if (isMountedRef.current) {
        setErrorText(
          isLikelyNetworkError(err)
            ? 'You are offline. Reconnect to delete selected messages.'
            : err instanceof Error
              ? err.message
              : 'Unable to delete selected messages.'
        );
      }
    } finally {
      if (isMountedRef.current) {
        setIsDeletingSelected(false);
      }
    }
  };

  const handleClearAllMessages = async () => {
    if (!showAdminControls || isClearingAllMessages || isDeletingSelected) return;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsBrowserOnline(false);
      setHasNetworkError(true);
      setErrorText('You are offline. Reconnect to clear messages.');
      return;
    }

    setIsClearingAllMessages(true);
    setErrorText(null);

    try {
      const { error } = await supabase
        .from('messages')
        .delete()
        .eq('room', room);

      if (!isMountedRef.current) return;

      if (error) {
        const offlineNow = isLikelyNetworkError(error);
        setHasNetworkError(offlineNow);
        setErrorText(
          offlineNow
            ? 'You are offline. Reconnect to clear messages.'
            : error.message || 'Unable to clear room messages.'
        );
        return;
      }

      try {
        await supabase
          .from('message_reads')
          .delete()
          .eq('room', room);
      } catch {
        // Non-critical cleanup if no read rows exist
      }

      if (!isMountedRef.current) return;

      knownMessageIdsRef.current.clear();
      setMessages([]);
      setHasMore(false);
      setRoomReads([]);
      setExpandedSeenMsgId(null);
      setSelectedMessageIds(new Set());
      setIsSelectMode(false);
      setConfirmClearAllMessages(false);
      setConfirmDeleteMsgId(null);
      setReplyingTo(null);
      setHighlightedMsgId(null);
    } catch (err) {
      if (isMountedRef.current) {
        setErrorText(
          isLikelyNetworkError(err)
            ? 'You are offline. Reconnect to clear messages.'
            : err instanceof Error
              ? err.message
              : 'Unable to clear room messages.'
        );
      }
    } finally {
      if (isMountedRef.current) {
        setIsClearingAllMessages(false);
      }
    }
  };

  const handleToggleNotifications = async () => {
    if (isUpdatingNotify || isTogglingNotifyRef.current) return;

    if (notificationsEnabled) {
      // Turning OFF: update localStorage & state immediately, then remove subscription
      try {
        localStorage.setItem(NOTIFY_ENABLED_STORAGE_KEY, 'false');
      } catch {
        // Ignore storage errors
      }
      notificationsEnabledRef.current = false;
      setNotificationsEnabled(false);
      setErrorText(null);
      isTogglingNotifyRef.current = true;
      setIsUpdatingNotify(true);

      try {
        if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
          const reg = await navigator.serviceWorker.getRegistration();
          const sub = await reg?.pushManager?.getSubscription();
          if (sub) {
            const endpoint = sub.endpoint;
            if (endpoint && navigator.onLine) {
              const { error: deleteError } = await supabase
                .from('push_subscriptions')
                .delete()
                .eq('endpoint', endpoint);
              if (deleteError) {
                console.error('[SecretRoom] push_subscriptions delete failed:', deleteError);
                if (isMountedRef.current) {
                  setErrorText(
                    `Failed to remove alert subscription: ${formatDetailedError(deleteError, 'database delete failed')}`
                  );
                }
              }
            }
            const unsubscribed = await sub.unsubscribe();
            if (!unsubscribed) {
              console.warn('[SecretRoom] PushSubscription.unsubscribe() returned false.');
            }
          }
        }
      } catch (err) {
        console.error('[SecretRoom] Failed to disable push notifications:', err);
        if (isMountedRef.current) {
          setErrorText(
            `Failed to disable alerts: ${formatDetailedError(err, 'unable to unsubscribe device')}`
          );
        }
      } finally {
        isTogglingNotifyRef.current = false;
        if (isMountedRef.current) {
          setIsUpdatingNotify(false);
        }
      }
      return;
    }

    // Turning ON: strictly guard support, permission, and VAPID key
    if (
      typeof window === 'undefined' ||
      !('Notification' in window) ||
      typeof navigator === 'undefined' ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window)
    ) {
      setErrorText('Install to Home Screen first to enable background alerts.');
      return;
    }

    const rawVapidPublicKey = import.meta.env.VITE_VAPID_PUBLIC_KEY;
    const rawVapidStr = rawVapidPublicKey == null ? '' : String(rawVapidPublicKey);
    const vapidPublicKey = rawVapidStr.trim();

    if (!vapidPublicKey) {
      setErrorText('Background alerts are not configured yet (VITE_VAPID_PUBLIC_KEY is empty).');
      return;
    }

    let applicationServerKey: Uint8Array<ArrayBuffer>;
    try {
      applicationServerKey = urlBase64ToUint8Array(vapidPublicKey);
    } catch (keyErr) {
      setErrorText(
        `Invalid VAPID public key: ${formatDetailedError(keyErr, 'unable to decode base64url key')}`
      );
      return;
    }

    if (!navigator.onLine) {
      setIsBrowserOnline(false);
      setHasNetworkError(true);
      setErrorText('You are offline. Reconnect to enable alerts.');
      return;
    }

    isTogglingNotifyRef.current = true;
    setIsUpdatingNotify(true);
    setErrorText(null);

    try {
      const permission = await Notification.requestPermission();
      if (!isMountedRef.current) return;

      if (permission !== 'granted') {
        setErrorText(`Notification permission was not granted (${permission}).`);
        return;
      }

      let reg = await navigator.serviceWorker.getRegistration();
      if (!reg) {
        reg = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
      }
      reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<ServiceWorkerRegistration>((_, reject) => {
          window.setTimeout(() => {
            reject(new Error('Service worker did not become active in time.'));
          }, 8000);
        }),
      ]);
      if (!isMountedRef.current) return;

      if (!reg.active) {
        throw new Error('Service worker registration has no active worker.');
      }

      let sub = await reg.pushManager.getSubscription();
      if (sub) {
        const existingAppServerKey = sub.options?.applicationServerKey ?? null;
        const keyMatches = applicationServerKeysMatch(
          existingAppServerKey,
          applicationServerKey
        );
        if (!keyMatches) {
          const oldEndpoint = sub.endpoint;
          await sub.unsubscribe();
          if (oldEndpoint && navigator.onLine) {
            await supabase.from('push_subscriptions').delete().eq('endpoint', oldEndpoint);
          }
          sub = null;
        }
      }

      if (!sub) {
        const isUint8Array = applicationServerKey instanceof Uint8Array;
        const byteLength = applicationServerKey?.byteLength ?? -1;
        const firstByte = byteLength > 0 ? applicationServerKey[0] : undefined;

        if (!isUint8Array || byteLength !== 65 || firstByte !== 4) {
          throw new Error(
            'Invalid applicationServerKey before subscribe: expected Uint8Array of 65 bytes starting with 0x04.'
          );
        }

        try {
          sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey,
          });
        } catch (subErr) {
          setErrorText(
            `Push subscribe failed: ${formatDetailedError(subErr, 'browser push registration failed')}`
          );
          return;
        }
      }

      const json = sub.toJSON();
      const endpoint = sub.endpoint || json.endpoint || '';
      const p256dh = json.keys?.p256dh ?? '';
      const auth = json.keys?.auth ?? '';

      if (!endpoint || !p256dh || !auth) {
        console.error('[SecretRoom] Incomplete PushSubscription keys:', {
          hasEndpoint: Boolean(endpoint),
          hasP256dh: Boolean(p256dh),
          hasAuth: Boolean(auth),
        });
        setErrorText('Unable to register push subscription: browser returned incomplete keys.');
        return;
      }

      const { error } = await supabase.from('push_subscriptions').upsert(
        {
          room,
          subscriber_name: displayName.trim() || 'Member',
          endpoint,
          p256dh,
          auth,
        },
        { onConflict: 'endpoint' }
      );

      if (!isMountedRef.current) return;

      if (error) {
        console.error('[SecretRoom] push_subscriptions upsert failed:', error);
        setErrorText(
          `Alert subscription save failed: ${formatDetailedError(error, 'unable to save alert subscription')}`
        );
        return;
      }

      try {
        localStorage.setItem(NOTIFY_ENABLED_STORAGE_KEY, 'true');
      } catch {
        // Ignore storage errors
      }
      notificationsEnabledRef.current = true;
      setNotificationsEnabled(true);
      warmUpAudioContext();
    } catch (err) {
      console.error('[SecretRoom] Failed to enable background alerts:', err);
      if (isMountedRef.current) {
        setErrorText(
          typeof navigator !== 'undefined' && !navigator.onLine
            ? 'You are offline. Reconnect to enable alerts.'
            : `Unable to enable alerts: ${formatDetailedError(err, 'unexpected error')}`
        );
      }
    } finally {
      isTogglingNotifyRef.current = false;
      if (isMountedRef.current) {
        setIsUpdatingNotify(false);
      }
    }
  };

  const isRealtimeError =
    realtimeStatus === 'TIMED_OUT' ||
    realtimeStatus === 'CHANNEL_ERROR' ||
    realtimeStatus === 'CLOSED';
  const isOfflineState = !isBrowserOnline || isRealtimeError || hasNetworkError;
  const isOnlineConnected = isBrowserOnline && realtimeStatus === 'SUBSCRIBED' && !hasNetworkError;

  const connectionLabel = isOfflineState
    ? 'Offline'
    : isManualOffline
      ? 'Offline'
      : isOnlineConnected
        ? 'Online'
        : 'Connecting';
  const connectionDetail = !isBrowserOnline
    ? 'No internet connection'
    : isRealtimeError || hasNetworkError
      ? 'Disconnected from server'
      : isManualOffline
        ? 'Status set to Offline (presence hidden)'
        : isOnlineConnected
          ? 'Connected'
          : 'Connecting to live updates';
  const statusDotClass = isOfflineState
    ? 'bg-[#F87171]'
    : isManualOffline
      ? 'bg-[#94A3B8]'
      : isOnlineConnected
        ? 'bg-[#C084FC]'
        : 'bg-[#FBBF24] animate-pulse';
  const statusTextClass = isOfflineState
    ? 'text-[#FCA5A5]'
    : isManualOffline
      ? 'text-[#CBD5E1]'
      : isOnlineConnected
        ? 'text-[#C4B5FD]'
        : 'text-[#FDE68A]';

  const currentMemberColorHex = currentMember ? getColorHex(currentMember.color_id) : null;

  return (
    <div className="calc-root bg-[#0F071A] text-white">
      <main className="ios-safe-container m-auto w-full min-w-[300px] min-h-[340px] max-w-[430px] landscape:max-w-[760px] h-full flex flex-col overflow-hidden">
        {/* Header Bar */}
        <header className="flex items-center justify-between gap-2 pb-2 border-b border-[#3F2A68]/60 shrink-0">
          <button
            type="button"
            onClick={onBackToCalc}
            aria-label="Back to Calculator"
            title="Back to Calculator"
            className="min-h-[44px] flex items-center cursor-pointer shrink-0"
          >
            <span className="h-[34px] w-[34px] rounded-xl bg-[#3F2A68] hover:bg-[#583D8C] active:bg-[#583D8C] text-white flex items-center justify-center transition-colors">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M15 18l-6-6 6-6" />
              </svg>
            </span>
          </button>

          <div className="flex flex-col items-center justify-center min-w-0">
            <h1 className="text-[15px] font-semibold tracking-tight text-white truncate leading-tight">
              {room}
            </h1>
            <div
              role="status"
              aria-live="polite"
              aria-label={`Connection status: ${connectionLabel} (${connectionDetail})`}
              title={connectionDetail}
              className="mt-0.5 inline-flex items-center gap-1.5 text-[11px] font-medium leading-none"
            >
              <span
                aria-hidden="true"
                className={`w-2 h-2 rounded-full shrink-0 ${statusDotClass}`}
              />
              <span className={statusTextClass}>{connectionLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={isRefreshing}
              onClick={() => {
                void handleRefreshRoom();
              }}
              aria-label="Refresh room"
              title="Refresh messages, pins, presence, and seen status"
              className="min-h-[44px] flex items-center cursor-pointer shrink-0 disabled:opacity-60"
            >
              <span className="h-[34px] w-[34px] rounded-xl border border-[#3F2A68]/70 bg-[#180E2B] hover:bg-[#251742] text-[#C4B5FD] hover:text-white flex items-center justify-center transition-colors">
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className={isRefreshing ? 'animate-spin text-[#C084FC]' : ''}
                  aria-hidden="true"
                >
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                  <polyline points="21 3 21 9 15 9" />
                </svg>
              </span>
            </button>

            <button
              type="button"
              disabled={isUpdatingNotify}
              onClick={() => {
                void handleToggleNotifications();
              }}
              aria-pressed={notificationsEnabled}
              aria-label={notificationsEnabled ? 'Disable alerts' : 'Enable alerts'}
              title={notificationsEnabled ? 'Alerts: On' : 'Alerts: Off'}
              className="min-h-[44px] flex items-center cursor-pointer shrink-0 disabled:opacity-60"
            >
              <span
                className={`h-[34px] w-[34px] rounded-xl border flex items-center justify-center transition-colors ${
                  notificationsEnabled
                    ? 'bg-[#9333EA]/25 border-[#C084FC]/70 text-[#C084FC] hover:bg-[#9333EA]/35'
                    : 'bg-[#180E2B] border-[#3F2A68]/70 text-[#C4B5FD] hover:bg-[#251742]'
                }`}
              >
                {notificationsEnabled ? (
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.1"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="shrink-0 text-[#C084FC]"
                    aria-hidden="true"
                  >
                    <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
                    <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                  </svg>
                ) : (
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.1"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="shrink-0"
                    aria-hidden="true"
                  >
                    <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                    <path d="M18.63 13A17.89 17.89 0 0 1 18 8" />
                    <path d="M6.26 6.26A5.86 5.86 0 0 0 6 8c0 7-3 9-3 9h14" />
                    <path d="M18 8a6 6 0 0 0-9.33-5" />
                    <path d="M2 2l20 20" />
                  </svg>
                )}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setIsEditingName((prev) => {
                  const next = !prev;
                  if (next) {
                    setDraftName(displayName);
                    setTimeout(() => nameInputRef.current?.focus(), 0);
                  }
                  return next;
                });
              }}
              className="min-h-[44px] flex items-center justify-end cursor-pointer whitespace-nowrap shrink-0"
            >
              <span className="h-[34px] px-2.5 rounded-xl bg-[#251742] hover:bg-[#3F2A68] text-[#EDE9FE] text-[13px] font-medium flex items-center gap-1.5 max-w-[96px] sm:max-w-[132px] transition-colors">
                {currentMemberColorHex ? (
                  <span
                    aria-hidden="true"
                    className="w-3 h-3 rounded-full shrink-0"
                    style={{ backgroundColor: currentMemberColorHex }}
                  />
                ) : (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
                    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                    <circle cx="12" cy="7" r="4" />
                  </svg>
                )}
                <span className="truncate">{trimmedName || 'Set Name'}</span>
              </span>
            </button>
          </div>
        </header>

        {/* Compact Controls Bar */}
        <div className="pt-2 pb-1.5 border-b border-[#3F2A68]/40 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                setIsMembersOpen((prev) => {
                  const next = !prev;
                  setConfirmRemoveKey(null);
                  setConfirmResetMembers(false);
                  if (next) {
                    void fetchLatestRoomMembers();
                  }
                  return next;
                });
              }}
              aria-expanded={isMembersOpen}
              aria-label={`${onlineCount} online (${roomMembers.length} members)`}
              title={`${onlineCount} online · ${roomMembers.length} total members`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-[#180E2B] hover:bg-[#251742] border border-[#3F2A68]/70 text-[12px] font-medium text-[#EDE9FE] transition-colors cursor-pointer shrink-0"
            >
              <span className="tabular-nums font-semibold">{onlineCount}</span>
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="text-[#C4B5FD] shrink-0"
                aria-hidden="true"
              >
                <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
              {onlineRoomMembers.length > 0 && (
                <span className="flex items-center -space-x-1" aria-hidden="true">
                  {onlineRoomMembers.slice(0, 5).map((member) => {
                    const memberClientId = normalizeClientId(member.client_id);
                    return (
                      <span
                        key={member.id ?? memberClientId ?? member.member_name}
                        className="w-2.5 h-2.5 rounded-full shrink-0 ring-1 ring-[#0F071A]"
                        style={{ backgroundColor: getColorHex(member.color_id) }}
                      />
                    );
                  })}
                </span>
              )}
            </button>

            <div className="flex items-center gap-1.5 justify-end shrink-0">
              <button
                type="button"
                onClick={() => setIsPinnedOpen((prev) => !prev)}
                aria-expanded={isPinnedOpen}
                aria-label={`Pinned messages (${pinnedMessages.length})`}
                title={`Pinned messages (${pinnedMessages.length})`}
                className={`inline-flex items-center gap-1 h-[30px] px-2.5 rounded-full border text-[12px] font-medium transition-colors cursor-pointer shrink-0 ${
                  pinnedMessages.length > 0
                    ? isPinnedOpen
                      ? 'bg-[#9333EA]/25 border-[#C084FC]/70 text-[#EDE9FE] hover:bg-[#9333EA]/35'
                      : 'bg-[#180E2B] border-[#C084FC]/50 text-[#EDE9FE] hover:bg-[#251742]'
                    : 'bg-[#180E2B] border-[#3F2A68]/70 text-[#C4B5FD] hover:bg-[#251742]'
                }`}
              >
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill={pinnedMessages.length > 0 ? 'currentColor' : 'none'}
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className={pinnedMessages.length > 0 ? 'text-[#C084FC] shrink-0' : 'shrink-0'}
                  aria-hidden="true"
                >
                  <path d="M12 17v5" />
                  <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
                </svg>
                {pinnedMessages.length > 0 && (
                  <span className="text-[11px] font-semibold tabular-nums leading-none text-[#EDE9FE]">
                    {pinnedMessages.length}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => setIsManualOffline((prev) => !prev)}
                aria-pressed={!isManualOffline}
                aria-label={
                  isManualOffline
                    ? 'Status: Offline — tap to go Online'
                    : 'Status: Online — tap to go Offline'
                }
                title={
                  isManualOffline
                    ? 'Status: Offline — tap to go Online'
                    : 'Status: Online — tap to go Offline'
                }
                className={`inline-flex items-center gap-1.5 h-[30px] px-3 rounded-full border text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  isManualOffline
                    ? 'bg-[#F87171]/15 border-[#F87171]/60 text-[#FCA5A5] hover:bg-[#F87171]/25'
                    : 'bg-[#9333EA]/25 border-[#C084FC]/70 text-[#EDE9FE] hover:bg-[#9333EA]/35'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    isManualOffline ? 'bg-[#F87171]' : 'bg-[#C084FC]'
                  }`}
                />
                <span>{isManualOffline ? 'Status: Offline' : 'Status: Online'}</span>
              </button>

              {isAdmin && (
                <button
                  type="button"
                  onClick={handleToggleAdminMode}
                  aria-pressed={isAdminEnabled}
                  aria-label={isAdminEnabled ? 'Disable Admin controls' : 'Enable Admin controls'}
                  title={isAdminEnabled ? 'Admin controls: On' : 'Admin controls: Off'}
                  className={`w-[30px] h-[30px] rounded-full border flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                    isAdminEnabled
                      ? 'bg-[#9333EA]/25 border-[#C084FC]/70 text-[#C084FC] hover:bg-[#9333EA]/35'
                      : 'bg-[#180E2B] border-[#3F2A68]/70 text-[#C4B5FD] hover:bg-[#251742]'
                  }`}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="3" />
                    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
                  </svg>
                </button>
              )}
            </div>
          </div>

          {isPinnedOpen && (
            <div className="mt-2 rounded-2xl bg-[#180E2B] border border-[#3F2A68]/80 p-3 space-y-2">
              {pinnedMessages.length === 0 ? (
                <p className="text-[12px] text-[#C4B5FD]">
                  No pinned messages yet — tap the pin icon on any message to save it here.
                </p>
              ) : (
                <div className="space-y-1.5 max-h-[168px] overflow-y-auto history-scroll pr-0.5">
                  {pinnedMessages.map((pinned) => {
                    const pinnedIdStr = String(pinned.id);
                    const pinnedClientId = normalizeClientId(pinned.client_id);
                    const pinnedColorHex =
                      (pinnedClientId
                        ? memberColorByClientIdMap.get(pinnedClientId)
                        : undefined) ??
                      memberColorMap.get(pinned.sender.trim().toLowerCase()) ??
                      FALLBACK_AVATAR_HEX;
                    const pinnedTime = formatMessageTime(pinned.created_at);

                    return (
                      <div
                        key={pinnedIdStr}
                        className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border bg-[#22143B] border-[#3F2A68]/60 hover:border-[#C084FC]/50 transition-colors"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            jumpToMessageById(pinnedIdStr);
                          }}
                          className="flex-1 min-w-0 text-left cursor-pointer"
                        >
                          <div className="flex items-center gap-1.5 text-[11px] text-[#C4B5FD]">
                            <span
                              aria-hidden="true"
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: pinnedColorHex }}
                            />
                            <span className="font-semibold text-[#EDE9FE] truncate">
                              {pinned.sender}
                            </span>
                            {pinnedTime && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="tabular-nums shrink-0">{pinnedTime}</span>
                              </>
                            )}
                          </div>
                          <div className="mt-0.5 text-[12px] text-white/90 truncate">
                            {pinned.text}
                          </div>
                        </button>

                        <button
                          type="button"
                          disabled={pinningMsgId === pinnedIdStr}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleTogglePinMessage(pinned);
                          }}
                          aria-label={`Unpin message from ${pinned.sender}`}
                          className="px-2 py-1 rounded-lg bg-[#180E2B] hover:bg-[#251742] border border-[#3F2A68]/70 text-[11px] font-medium text-[#C4B5FD] hover:text-white disabled:opacity-50 transition-colors cursor-pointer shrink-0"
                        >
                          {pinningMsgId === pinnedIdStr ? '...' : 'Unpin'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {showAdminControls && (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#180E2B] border border-[#3F2A68]/70 px-2.5 py-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  disabled={messages.length === 0 || isDeletingSelected || isClearingAllMessages}
                  onClick={() => {
                    setConfirmClearAllMessages(false);
                    setConfirmDeleteMsgId(null);
                    setIsSelectMode((prev) => {
                      const next = !prev;
                      if (!next) {
                        setSelectedMessageIds(new Set());
                      }
                      return next;
                    });
                  }}
                  className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-default ${
                    isSelectMode
                      ? 'bg-[#251742] border-[#C084FC]/70 text-white'
                      : 'bg-[#22143B] border-[#3F2A68]/70 text-[#EDE9FE] hover:bg-[#251742]'
                  }`}
                >
                  {isSelectMode ? 'Cancel Select' : 'Select'}
                </button>

                {isSelectMode && (
                  <button
                    type="button"
                    disabled={
                      selectedMessageIds.size === 0 ||
                      isDeletingSelected ||
                      isClearingAllMessages
                    }
                    onClick={() => {
                      void handleDeleteSelectedMessages();
                    }}
                    className="px-2.5 py-1 rounded-lg bg-[#DC2626] hover:bg-[#B91C1C] disabled:bg-[#251742] disabled:text-[#856BAE] text-[11px] font-semibold text-white transition-colors cursor-pointer disabled:cursor-default whitespace-nowrap"
                  >
                    {isDeletingSelected
                      ? 'Deleting...'
                      : `Delete Selected (${selectedMessageIds.size})`}
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {confirmClearAllMessages ? (
                  <>
                    <button
                      type="button"
                      disabled={isClearingAllMessages || isDeletingSelected}
                      onClick={() => {
                        void handleClearAllMessages();
                      }}
                      className="px-2.5 py-1 rounded-lg bg-[#DC2626] hover:bg-[#B91C1C] disabled:opacity-60 text-[11px] font-semibold text-white cursor-pointer whitespace-nowrap"
                    >
                      {isClearingAllMessages ? 'Clearing...' : 'Confirm Clear All?'}
                    </button>
                    <button
                      type="button"
                      disabled={isClearingAllMessages}
                      onClick={() => setConfirmClearAllMessages(false)}
                      className="px-2 py-1 rounded-lg bg-[#22143B] hover:bg-[#251742] text-[11px] text-[#C4B5FD] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={
                      messages.length === 0 ||
                      isClearingAllMessages ||
                      isDeletingSelected
                    }
                    onClick={() => {
                      setConfirmClearAllMessages(true);
                      setConfirmDeleteMsgId(null);
                    }}
                    className="px-2.5 py-1 rounded-lg border border-[#DC2626]/40 bg-[#DC2626]/10 hover:bg-[#DC2626]/20 text-[11px] font-medium text-[#FCA5A5] disabled:opacity-40 disabled:cursor-default transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Clear All Messages
                  </button>
                )}
              </div>
            </div>
          )}

          {isMembersOpen && (
            <div className="mt-2 rounded-2xl bg-[#180E2B] border border-[#3F2A68]/80 p-3 space-y-3">
              {roomMembers.length === 0 ? (
                <p className="text-[12px] text-[#C4B5FD]">
                  No members yet — send a message or set a display name to join.
                </p>
              ) : (
                <div className="space-y-1.5 max-h-[168px] overflow-y-auto history-scroll pr-0.5">
                  {roomMembers.map((member) => {
                    const memberClientId = normalizeClientId(member.client_id);
                    const memberNameLower = member.member_name.trim().toLowerCase();
                    const memberKey =
                      memberClientId ?? (member.id != null ? `row-${member.id}` : memberNameLower);
                    const hasOwnClientRow = Boolean(
                      currentMember && normalizeClientId(currentMember.client_id) === clientId
                    );
                    const isSelf = memberClientId
                      ? memberClientId === clientId
                      : !hasOwnClientRow &&
                        trimmedName.length > 0 &&
                        memberNameLower === trimmedName.toLowerCase();
                    const isMemberOnline = memberClientId
                      ? onlineClientIds.has(memberClientId)
                      : onlineUsers.has(memberNameLower);
                    const isConfirmingRemove = confirmRemoveKey === memberKey;
                    const isRemoving = removingMemberKey === memberKey;

                    return (
                      <div
                        key={member.id ?? memberKey}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border bg-[#22143B] border-[#3F2A68]/50 transition-colors"
                      >
                        <div className="flex-1 min-w-0 flex items-center gap-2 text-left">
                          <MemberAvatar
                            colorHex={getColorHex(member.color_id)}
                            isOnline={isMemberOnline}
                            sizeClass="w-6 h-6"
                            dotSizeClass="w-2.5 h-2.5"
                            dotRingClass="ring-2 ring-[#0F071A]"
                          />
                          <span className="text-[12px] font-medium text-white truncate">
                            {member.member_name}
                          </span>
                          {isSelf && (
                            <span className="text-[11px] text-[#C084FC] font-medium shrink-0">
                              (You)
                            </span>
                          )}
                        </div>

                        {showAdminControls && (
                          <div className="flex items-center gap-1.5 shrink-0">
                            {isConfirmingRemove ? (
                              <>
                                <button
                                  type="button"
                                  disabled={isRemoving || isResettingMembers}
                                  onClick={() => {
                                    void handleRemoveMember(member);
                                  }}
                                  className="px-2 py-0.5 rounded-lg bg-[#DC2626] hover:bg-[#B91C1C] disabled:opacity-60 text-[11px] font-semibold text-white cursor-pointer"
                                >
                                  {isRemoving ? 'Removing...' : 'Confirm?'}
                                </button>
                                <button
                                  type="button"
                                  disabled={isRemoving}
                                  onClick={() => setConfirmRemoveKey(null)}
                                  aria-label={`Cancel removing ${member.member_name}`}
                                  className="px-1.5 py-0.5 rounded-lg bg-[#180E2B] hover:bg-[#251742] text-[11px] text-[#C4B5FD] cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={Boolean(removingMemberKey) || isResettingMembers}
                                onClick={() => {
                                  setConfirmRemoveKey(memberKey);
                                  setConfirmResetMembers(false);
                                }}
                                aria-label={`Remove ${member.member_name}`}
                                className="px-2 py-0.5 rounded-lg text-[11px] font-medium text-[#C4B5FD]/80 hover:text-[#FCA5A5] hover:bg-[#0F071A]/50 disabled:opacity-50 transition-colors cursor-pointer"
                              >
                                Remove
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {showAdminControls && roomMembers.length > 0 && (
                <div className="pt-1.5 border-t border-[#3F2A68]/40 flex items-center justify-end gap-2">
                  {confirmResetMembers ? (
                    <>
                      <button
                        type="button"
                        disabled={isResettingMembers}
                        onClick={() => {
                          void handleResetMembers();
                        }}
                        className="text-[11px] font-semibold text-[#FCA5A5] hover:text-white disabled:opacity-60 cursor-pointer"
                      >
                        {isResettingMembers ? 'Resetting...' : 'Confirm reset?'}
                      </button>
                      <button
                        type="button"
                        disabled={isResettingMembers}
                        onClick={() => setConfirmResetMembers(false)}
                        className="text-[11px] text-[#C4B5FD] hover:text-white cursor-pointer"
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={isResettingMembers || Boolean(removingMemberKey)}
                      onClick={() => {
                        setConfirmResetMembers(true);
                        setConfirmRemoveKey(null);
                      }}
                      className="text-[11px] font-medium text-[#C4B5FD]/70 hover:text-[#FCA5A5] disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      Reset list
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Display Name & Color Editor Bar */}
        {isEditingName && (
          <div className="py-2.5 border-b border-[#3F2A68]/50 space-y-2.5 shrink-0">
            <div className="flex items-center gap-2">
              <label htmlFor="secret-display-name" className="text-[13px] font-medium text-[#C4B5FD] whitespace-nowrap">
                Name
              </label>
              <input
                ref={nameInputRef}
                id="secret-display-name"
                type="text"
                value={draftName}
                maxLength={32}
                placeholder="Enter display name..."
                onChange={(e) => {
                  setDraftName(e.target.value);
                  if (errorText) setErrorText(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleSaveName();
                  }
                }}
                style={{ WebkitUserSelect: 'text', userSelect: 'text' }}
                className="flex-1 min-w-0 h-[40px] rounded-xl bg-[#180E2B] border border-[#3F2A68] px-3 text-[15px] text-white placeholder-[#856BAE] focus:outline-none focus:border-[#C084FC]"
              />
              {draftName.trim() && (
                <button
                  type="button"
                  disabled={isSavingName}
                  onClick={() => {
                    void handleSaveName();
                  }}
                  className="min-h-[40px] px-3 rounded-xl bg-[#9333EA] active:bg-[#7E22CE] disabled:opacity-60 text-[13px] font-semibold text-white cursor-pointer whitespace-nowrap"
                >
                  {isSavingName ? 'Saving...' : 'Save'}
                </button>
              )}
              {trimmedName && (
                <button
                  type="button"
                  onClick={() => {
                    setDraftName(displayName);
                    setIsEditingName(false);
                    setErrorText(null);
                  }}
                  className="min-h-[40px] px-2.5 rounded-xl bg-[#251742] hover:bg-[#3F2A68] text-[13px] font-medium text-[#EDE9FE] cursor-pointer whitespace-nowrap"
                >
                  Cancel
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 px-0.5">
              <span className="text-[12px] font-medium text-[#C4B5FD]">
                Your color
              </span>
              <div className="flex items-center gap-2.5 shrink-0">
                {ROOM_COLORS.map((color) => {
                  const owner = colorOwnerMap.get(color.id);
                  const ownerClientId = owner ? normalizeClientId(owner.client_id) : null;
                  const ownerMatchesSelf =
                    !!owner &&
                    (currentMember
                      ? owner === currentMember || (!!ownerClientId && ownerClientId === clientId)
                      : !!ownerClientId && ownerClientId === clientId);
                  const isOwnedBySelf = currentMember
                    ? currentMember.color_id === color.id
                    : ownerMatchesSelf;
                  const isTakenByOther = !!owner && !ownerMatchesSelf;
                  const tooltip = isTakenByOther
                    ? `Taken by ${owner.member_name}`
                    : isOwnedBySelf
                      ? `${color.label} (Your color)`
                      : `Choose ${color.label}`;

                  return (
                    <button
                      key={color.id}
                      type="button"
                      disabled={isTakenByOther || isUpdatingColor || isResettingMembers}
                      aria-disabled={isTakenByOther || isUpdatingColor || isResettingMembers}
                      aria-label={tooltip}
                      title={tooltip}
                      onClick={() => {
                        void handleSelectColor(color.id);
                      }}
                      style={{ backgroundColor: color.hex }}
                      className={`relative w-7 h-7 rounded-full flex items-center justify-center transition-transform focus:outline-none focus-visible:ring-2 focus-visible:ring-white ${
                        isOwnedBySelf
                          ? 'ring-2 ring-white ring-offset-2 ring-offset-[#0F071A] scale-105 cursor-default'
                          : isTakenByOther
                            ? 'opacity-40 cursor-not-allowed'
                            : 'hover:scale-110 active:scale-95 cursor-pointer'
                      }`}
                    >
                      {isTakenByOther && (
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="#0F071A"
                          strokeWidth="2.6"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <rect x="5" y="11" width="14" height="10" rx="2" />
                          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                        </svg>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* Inline Error Banner */}
        {errorText && (
          <div
            role="alert"
            className="mt-2 px-3 py-2 rounded-xl bg-[#180E2B] border border-[#C084FC]/40 text-[13px] text-[#EDE9FE] flex items-center justify-between gap-2 shrink-0"
          >
            <span className="min-w-0 break-words leading-snug">{errorText}</span>
            <button
              type="button"
              onClick={() => setErrorText(null)}
              aria-label="Dismiss message"
              className="text-[#C4B5FD] hover:text-white text-[12px] font-semibold px-1 cursor-pointer shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Messages Feed */}
        <div
          ref={feedRef}
          className="history-scroll flex-1 min-h-0 overflow-y-auto overflow-x-hidden py-3 space-y-2.5"
          style={{ WebkitUserSelect: 'text', userSelect: 'text', touchAction: 'pan-y' }}
        >
          {isLoading ? (
            <div className="h-full flex items-center justify-center">
              <p className="text-[14px] text-[#C4B5FD]">Loading messages...</p>
            </div>
          ) : messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-6">
              {isOfflineState ? (
                <>
                  <p className="text-[15px] font-medium text-[#FCA5A5]">You&apos;re offline</p>
                  <p className="mt-1 text-[13px] text-[#C4B5FD]">
                    Connect to the internet to load and send messages in {room}.
                  </p>
                  <button
                    type="button"
                    onClick={() => setReconnectTick((prev) => prev + 1)}
                    className="mt-3 min-h-[36px] px-4 rounded-xl bg-[#251742] hover:bg-[#3F2A68] border border-[#3F2A68]/70 text-[13px] font-medium text-[#EDE9FE] transition-colors cursor-pointer"
                  >
                    Retry
                  </button>
                </>
              ) : (
                <>
                  <p className="text-[15px] font-medium text-[#EDE9FE]">No messages yet</p>
                  <p className="mt-1 text-[13px] text-[#C4B5FD]">
                    Send the first message in {room}.
                  </p>
                </>
              )}
            </div>
          ) : (
            <>
              {hasMore && unpinnedMessageCount < MAX_STORED_MESSAGES && (
                <div className="flex justify-center pb-1">
                  <button
                    type="button"
                    onClick={handleLoadMore}
                    disabled={isLoadingMore}
                    className="min-h-[36px] px-4 rounded-xl bg-[#251742] hover:bg-[#3F2A68] active:bg-[#3F2A68] disabled:opacity-60 border border-[#3F2A68]/70 text-[13px] font-medium text-[#EDE9FE] transition-colors cursor-pointer disabled:cursor-default"
                  >
                    {isLoadingMore ? 'Loading...' : 'Load more'}
                  </button>
                </div>
              )}

              {messages.map((msg) => {
              const msgIdStr = String(msg.id);
              const msgClientId = normalizeClientId(msg.client_id);
              const isOwn = msgClientId
                ? msgClientId === clientId
                : trimmedName.length > 0 &&
                  msg.sender.trim().toLowerCase() === trimmedName.toLowerCase();
              const timeStr = formatMessageTime(msg.created_at);
              const isFirstUnread =
                firstUnreadMessageId !== null && msgIdStr === firstUnreadMessageId;
              const avatarHex =
                (msgClientId ? memberColorByClientIdMap.get(msgClientId) : undefined) ??
                memberColorMap.get(msg.sender.trim().toLowerCase()) ??
                FALLBACK_AVATAR_HEX;
              const isSenderOnline = msgClientId
                ? onlineClientIds.has(msgClientId)
                : onlineUsers.has(msg.sender.trim().toLowerCase());

              const replyToIdStr =
                msg.reply_to_id != null && String(msg.reply_to_id).trim() !== ''
                  ? String(msg.reply_to_id)
                  : null;
              const hasReplyMeta =
                replyToIdStr !== null ||
                (typeof msg.reply_to_text === 'string' && msg.reply_to_text.trim().length > 0);
              const referencedMsg = replyToIdStr
                ? messages.find((candidate) => String(candidate.id) === replyToIdStr) ?? null
                : null;
              const isOriginalDeletedOrMissing =
                hasReplyMeta &&
                ((replyToIdStr !== null &&
                  (deletedMessageIds.has(replyToIdStr) || (!referencedMsg && !hasMore))) ||
                  (!referencedMsg && !msg.reply_to_text?.trim()));
              const quotedSender =
                referencedMsg?.sender || msg.reply_to_sender?.trim() || 'Member';
              const quotedSnippet = isOriginalDeletedOrMissing
                ? 'Original message unavailable'
                : referencedMsg?.text ?? msg.reply_to_text ?? 'Original message unavailable';
              const canJumpToOriginal = Boolean(referencedMsg && replyToIdStr);
              const isHighlighted = highlightedMsgId === msgIdStr;
              const swipeOffsetX = swipingMsg?.id === msgIdStr ? swipingMsg.offsetX : 0;

              const msgSeenReaders = seenReadersByMessageId.get(msgIdStr) ?? [];
              const isSeenExpanded =
                expandedSeenMsgId === msgIdStr && msgSeenReaders.length > 0;

              const triggerReply = () => {
                setReplyingTo({
                  id: msgIdStr,
                  sender: msg.sender,
                  text: msg.text,
                });
                setTimeout(() => messageInputRef.current?.focus(), 0);
              };

              const jumpToReferencedMessage = () => {
                if (!replyToIdStr) return;
                jumpToMessageById(replyToIdStr);
              };

              return (
                <React.Fragment key={msgIdStr}>
                  {isFirstUnread && (
                    <div
                      role="separator"
                      aria-label="Unread messages"
                      className="my-2 flex items-center gap-2 px-1"
                    >
                      <div className="h-px flex-1 bg-[#C084FC]/35" />
                      <span className="text-[11px] font-medium tracking-wide text-[#C084FC] whitespace-nowrap">
                        — Unread messages —
                      </span>
                      <div className="h-px flex-1 bg-[#C084FC]/35" />
                    </div>
                  )}

                  <div
                    ref={(el) => {
                      if (el) {
                        messageElementRefs.current.set(msgIdStr, el);
                      } else {
                        messageElementRefs.current.delete(msgIdStr);
                      }
                    }}
                    className={`group flex flex-col ${isOwn ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`flex items-center gap-1.5 mb-0.5 text-[11px] text-[#C4B5FD] ${
                        isOwn ? 'pr-9' : 'pl-9'
                      }`}
                    >
                      <span className="font-medium text-[#EDE9FE]">{msg.sender}</span>
                      {timeStr && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">{timeStr}</span>
                        </>
                      )}
                      {msg.is_pinned && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-[#C084FC]">
                          <span aria-hidden="true">·</span>
                          <span>Pinned</span>
                        </span>
                      )}
                    </div>

                    <div
                      className={`flex items-end gap-2 max-w-full ${
                        isOwn ? 'flex-row-reverse' : 'flex-row'
                      } ${showAdminControls && isSelectMode ? 'cursor-pointer select-none' : ''}`}
                      onClick={
                        showAdminControls && isSelectMode
                          ? () => handleToggleSelectMessage(msgIdStr)
                          : undefined
                      }
                    >
                      {showAdminControls && isSelectMode && (
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={selectedMessageIds.has(msgIdStr)}
                          aria-label={`Select message from ${msg.sender}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleSelectMessage(msgIdStr);
                          }}
                          className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 self-center transition-colors cursor-pointer ${
                            selectedMessageIds.has(msgIdStr)
                              ? 'bg-[#9333EA] border-[#C084FC] text-white'
                              : 'bg-[#180E2B] border-[#3F2A68] text-transparent hover:border-[#C084FC]'
                          }`}
                        >
                          <svg
                            width="12"
                            height="12"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="3"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        </button>
                      )}

                      <MemberAvatar
                        colorHex={avatarHex}
                        isOnline={isSenderOnline}
                      />

                      <div
                        data-seen-scope={msgSeenReaders.length > 0 ? msgIdStr : undefined}
                        style={{
                          touchAction: 'pan-y',
                          ...(swipeOffsetX !== 0
                            ? { transform: `translateX(${swipeOffsetX}px)` }
                            : {}),
                        }}
                        onClick={
                          !(showAdminControls && isSelectMode) && msgSeenReaders.length > 0
                            ? (e) => {
                                if (didSwipeRef.current) {
                                  didSwipeRef.current = false;
                                  return;
                                }
                                const targetEl = e.target as HTMLElement | null;
                                if (targetEl?.closest('button, a, input, textarea, select')) {
                                  return;
                                }
                                const selection =
                                  typeof window !== 'undefined'
                                    ? window.getSelection()?.toString()
                                    : '';
                                if (selection && selection.length > 0) return;
                                e.stopPropagation();
                                setExpandedSeenMsgId((prev) =>
                                  prev === msgIdStr ? null : msgIdStr
                                );
                              }
                            : undefined
                        }
                        onTouchStart={
                          !(showAdminControls && isSelectMode)
                            ? (e) => {
                                e.stopPropagation();
                                didSwipeRef.current = false;
                                if (e.touches.length !== 1) return;
                                const touch = e.touches[0];
                                replySwipeRef.current = {
                                  msgId: msgIdStr,
                                  isOwn,
                                  startX: touch.clientX,
                                  startY: touch.clientY,
                                  offsetX: 0,
                                  isHorizontal: null,
                                };
                              }
                            : undefined
                        }
                        onTouchMove={
                          !(showAdminControls && isSelectMode)
                            ? (e) => {
                                const swipe = replySwipeRef.current;
                                if (!swipe || swipe.msgId !== msgIdStr || e.touches.length !== 1) {
                                  return;
                                }
                                e.stopPropagation();
                                const touch = e.touches[0];
                                const dx = touch.clientX - swipe.startX;
                                const dy = touch.clientY - swipe.startY;
                                if (swipe.isHorizontal === null) {
                                  if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
                                  const isReplyDirection = swipe.isOwn ? dx < 0 : dx > 0;
                                  swipe.isHorizontal =
                                    Math.abs(dx) > Math.abs(dy) && isReplyDirection;
                                }
                                if (!swipe.isHorizontal) return;
                                didSwipeRef.current = true;
                                const clamped = swipe.isOwn
                                  ? Math.max(-52, Math.min(0, dx))
                                  : Math.max(0, Math.min(52, dx));
                                swipe.offsetX = clamped;
                                setSwipingMsg({ id: msgIdStr, offsetX: clamped });
                              }
                            : undefined
                        }
                        onTouchEnd={
                          !(showAdminControls && isSelectMode)
                            ? (e) => {
                                e.stopPropagation();
                                const swipe = replySwipeRef.current;
                                const finalOffset =
                                  swipe?.msgId === msgIdStr ? swipe.offsetX : 0;
                                replySwipeRef.current = null;
                                setSwipingMsg(null);
                                if (
                                  swipe?.msgId === msgIdStr &&
                                  swipe.isHorizontal &&
                                  Math.abs(finalOffset) >= 38
                                ) {
                                  didSwipeRef.current = true;
                                  triggerReply();
                                }
                              }
                            : undefined
                        }
                        onTouchCancel={(e) => {
                          e.stopPropagation();
                          replySwipeRef.current = null;
                          setSwipingMsg(null);
                        }}
                        className={`${
                          showAdminControls ? 'max-w-[68%]' : 'max-w-[76%]'
                        } rounded-2xl px-3.5 py-2.5 text-[15px] leading-snug break-words ${
                          msgSeenReaders.length > 0 && !(showAdminControls && isSelectMode)
                            ? 'cursor-pointer'
                            : ''
                        } ${
                          swipeOffsetX !== 0
                            ? 'transition-none'
                            : 'transition-all duration-200 ease-out'
                        } ${
                          isOwn
                            ? 'bg-[#9333EA] text-white rounded-br-sm'
                            : 'bg-[#251742] text-white border border-[#3F2A68]/60 rounded-bl-sm'
                        } ${
                          showAdminControls &&
                          isSelectMode &&
                          selectedMessageIds.has(msgIdStr)
                            ? 'ring-2 ring-[#C084FC] ring-offset-1 ring-offset-[#0F071A]'
                            : isHighlighted
                              ? 'ring-2 ring-[#C084FC] ring-offset-2 ring-offset-[#0F071A] shadow-[0_0_20px_rgba(192,132,252,0.45)] animate-pulse'
                              : msg.is_pinned
                                ? 'ring-1 ring-[#C084FC]/45'
                                : ''
                        }`}
                      >
                        {hasReplyMeta && (
                          <button
                            type="button"
                            disabled={!canJumpToOriginal}
                            onClick={(e) => {
                              e.stopPropagation();
                              jumpToReferencedMessage();
                            }}
                            aria-label={
                              canJumpToOriginal
                                ? `Jump to replied message from ${quotedSender}`
                                : 'Original message unavailable'
                            }
                            className={`mb-1.5 w-full text-left rounded-lg px-2.5 py-1.5 border-l-2 transition-colors ${
                              isOwn
                                ? 'bg-[#0F071A]/25 border-[#EDE9FE]/80 hover:bg-[#0F071A]/35'
                                : 'bg-[#0F071A]/45 border-[#C084FC]/80 hover:bg-[#0F071A]/65'
                            } ${canJumpToOriginal ? 'cursor-pointer' : 'cursor-default opacity-80'}`}
                          >
                            {!isOriginalDeletedOrMissing && (
                              <div className="text-[11px] font-semibold text-[#EDE9FE] truncate leading-tight">
                                {quotedSender}
                              </div>
                            )}
                            <div
                              className={`text-[12px] truncate leading-tight ${
                                isOriginalDeletedOrMissing
                                  ? 'italic text-[#C4B5FD]/80'
                                  : isOwn
                                    ? 'text-[#FAF5FF]/90'
                                    : 'text-[#C4B5FD]'
                              }`}
                            >
                              {quotedSnippet}
                            </div>
                          </button>
                        )}
                        <div>{msg.text}</div>
                      </div>

                      {!(showAdminControls && isSelectMode) && (
                        <div className="flex items-center gap-0.5 shrink-0 self-center">
                          {confirmDeleteMsgId !== msgIdStr && (
                            <>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  triggerReply();
                                }}
                                aria-label={`Reply to ${msg.sender}`}
                                title={`Reply to ${msg.sender}`}
                                className="w-6 h-6 rounded-full flex items-center justify-center text-[#C4B5FD]/70 hover:text-white hover:bg-[#180E2B] opacity-75 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 transition-all cursor-pointer"
                              >
                                <svg
                                  width="13"
                                  height="13"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2.1"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  aria-hidden="true"
                                >
                                  <polyline points="9 17 4 12 9 7" />
                                  <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
                                </svg>
                              </button>

                              <button
                                type="button"
                                disabled={pinningMsgId === msgIdStr}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleTogglePinMessage(msg);
                                }}
                                aria-label={msg.is_pinned ? 'Unpin message' : 'Pin message'}
                                title={msg.is_pinned ? 'Unpin message' : 'Pin message'}
                                className={`w-6 h-6 rounded-full flex items-center justify-center hover:bg-[#180E2B] disabled:opacity-50 transition-all cursor-pointer ${
                                  msg.is_pinned
                                    ? 'text-[#C084FC] opacity-100'
                                    : 'text-[#C4B5FD]/70 hover:text-white opacity-75 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100'
                                }`}
                              >
                                <svg
                                  width="12"
                                  height="12"
                                  viewBox="0 0 24 24"
                                  fill={msg.is_pinned ? 'currentColor' : 'none'}
                                  stroke="currentColor"
                                  strokeWidth="2.1"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  aria-hidden="true"
                                >
                                  <path d="M12 17v5" />
                                  <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
                                </svg>
                              </button>
                            </>
                          )}

                          {showAdminControls && (
                            confirmDeleteMsgId === msgIdStr ? (
                              <>
                                <button
                                  type="button"
                                  disabled={deletingMsgId === msgIdStr}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleDeleteMessage(msg);
                                  }}
                                  className="px-2 py-0.5 rounded-lg bg-[#DC2626] hover:bg-[#B91C1C] disabled:opacity-60 text-[11px] font-semibold text-white cursor-pointer whitespace-nowrap"
                                >
                                  {deletingMsgId === msgIdStr ? 'Deleting...' : 'Delete?'}
                                </button>
                                <button
                                  type="button"
                                  disabled={deletingMsgId === msgIdStr}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setConfirmDeleteMsgId(null);
                                  }}
                                  aria-label="Cancel deleting message"
                                  className="px-1.5 py-0.5 rounded-lg bg-[#180E2B] hover:bg-[#251742] text-[11px] text-[#C4B5FD] cursor-pointer"
                                >
                                  ×
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={
                                  Boolean(deletingMsgId) ||
                                  isDeletingSelected ||
                                  isClearingAllMessages
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setConfirmDeleteMsgId(msgIdStr);
                                }}
                                aria-label="Delete message for everyone"
                                title="Delete message for everyone"
                                className="w-6 h-6 rounded-full flex items-center justify-center text-[#C4B5FD]/60 hover:text-[#FCA5A5] hover:bg-[#180E2B] disabled:opacity-40 transition-colors cursor-pointer"
                              >
                                <svg
                                  width="13"
                                  height="13"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2.2"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  aria-hidden="true"
                                >
                                  <path d="M18 6L6 18" />
                                  <path d="M6 6l12 12" />
                                </svg>
                              </button>
                            )
                          )}
                        </div>
                      )}
                    </div>

                    {msgSeenReaders.length > 0 && (
                      <div
                        className={`mt-1 flex flex-col gap-1 ${
                          isOwn ? 'items-end pr-9' : 'items-start pl-9'
                        }`}
                        style={{ touchAction: 'pan-y' }}
                      >
                        <div
                          aria-label={`Seen by ${msgSeenReaders.length} ${
                            msgSeenReaders.length === 1 ? 'person' : 'people'
                          }`}
                          className="inline-flex items-center -space-x-1 px-1 py-0.5 select-none"
                          style={{ touchAction: 'pan-y' }}
                        >
                          {msgSeenReaders.map((read, readerIdx) => {
                            const readClientId = normalizeClientId(read.client_id);
                            const readerName =
                              (readClientId
                                ? memberNameByClientIdMap.get(readClientId)
                                : undefined) ?? read.reader.trim();
                            const readerColorHex =
                              (readClientId
                                ? memberColorByClientIdMap.get(readClientId)
                                : undefined) ??
                              memberColorMap.get(readerName.toLowerCase()) ??
                              FALLBACK_AVATAR_HEX;
                            const readerKey =
                              readClientId ?? `${readerName.toLowerCase()}-${readerIdx}`;

                            return (
                              <span
                                key={readerKey}
                                aria-hidden="true"
                                className="w-3 h-3 rounded-full shrink-0 ring-2 ring-[#0F071A]"
                                style={{ backgroundColor: readerColorHex }}
                              />
                            );
                          })}
                        </div>

                        {isSeenExpanded && (
                          <div
                            data-seen-scope={msgIdStr}
                            className="rounded-xl bg-[#180E2B] border border-[#3F2A68]/80 px-2.5 py-1.5 text-[11px] text-[#EDE9FE] shadow-md space-y-1 max-w-[240px]"
                            style={{ touchAction: 'pan-y' }}
                          >
                            {msgSeenReaders.map((read, readerIdx) => {
                              const readClientId = normalizeClientId(read.client_id);
                              const readerName =
                                (readClientId
                                  ? memberNameByClientIdMap.get(readClientId)
                                  : undefined) ?? read.reader.trim();
                              const readerColorHex =
                                (readClientId
                                  ? memberColorByClientIdMap.get(readClientId)
                                  : undefined) ??
                                memberColorMap.get(readerName.toLowerCase()) ??
                                FALLBACK_AVATAR_HEX;
                              const seenTime = formatSeenTime(read.seen_at);
                              const readerKey =
                                readClientId ?? `${readerName.toLowerCase()}-${readerIdx}`;

                              return (
                                <div
                                  key={readerKey}
                                  className="flex items-center justify-between gap-2.5 leading-tight"
                                >
                                  <span className="inline-flex items-center gap-1.5 min-w-0">
                                    <span
                                      aria-hidden="true"
                                      className="w-2 h-2 rounded-full shrink-0"
                                      style={{ backgroundColor: readerColorHex }}
                                    />
                                    <span className="font-medium text-white truncate">
                                      {readerName}
                                    </span>
                                  </span>
                                  {seenTime && (
                                    <span className="text-[#C4B5FD] tabular-nums shrink-0">
                                      {seenTime}
                                    </span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </React.Fragment>
              );
            })}
            </>
          )}
          <div ref={listEndRef} />
        </div>

        {/* Message Composer */}
        <div
          className="pt-2 border-t border-[#3F2A68]/60 shrink-0"
          style={{ touchAction: 'pan-y' }}
        >
          {replyingTo && (
            <div className="mb-2 px-3 py-1.5 rounded-xl bg-[#180E2B] border border-[#3F2A68]/80 border-l-2 border-l-[#C084FC] flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-semibold text-[#C084FC] truncate leading-tight">
                  Replying to {replyingTo.sender}
                </div>
                <div className="text-[12px] text-[#EDE9FE]/85 truncate leading-tight mt-0.5">
                  {replyingTo.text}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReplyingTo(null)}
                aria-label="Cancel reply"
                title="Cancel reply"
                className="w-7 h-7 rounded-lg flex items-center justify-center text-[#C4B5FD] hover:text-white hover:bg-[#251742] transition-colors cursor-pointer shrink-0"
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M18 6L6 18" />
                  <path d="M6 6l12 12" />
                </svg>
              </button>
            </div>
          )}

          <form
            onSubmit={handleSend}
            className="flex items-center gap-2"
            style={{ touchAction: 'pan-y' }}
          >
            <input
              ref={messageInputRef}
              type="text"
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && replyingTo) {
                  e.preventDefault();
                  setReplyingTo(null);
                }
              }}
              placeholder={
                !isBrowserOnline
                  ? 'Offline — reconnect to send...'
                  : trimmedName
                    ? `Message as ${trimmedName}...`
                    : 'Type a message...'
              }
              aria-label="Message text"
              style={{ WebkitUserSelect: 'text', userSelect: 'text', touchAction: 'pan-y' }}
              className="flex-1 min-w-0 h-[44px] rounded-2xl bg-[#180E2B] border border-[#3F2A68] px-4 text-[16px] text-white placeholder-[#856BAE] focus:outline-none focus:border-[#C084FC]"
            />
            <button
              type="submit"
              disabled={isSending || !messageText.trim()}
              aria-label="Send message"
              className="h-[44px] px-4 rounded-2xl bg-[#9333EA] hover:bg-[#7E22CE] active:bg-[#7E22CE] disabled:bg-[#251742] disabled:text-[#856BAE] text-white text-[15px] font-semibold transition-colors cursor-pointer disabled:cursor-default whitespace-nowrap shrink-0 flex items-center gap-1.5"
            >
              <span>Send</span>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M22 2L11 13" />
                <path d="M22 2L15 22l-4-9-9-4 20-7z" />
              </svg>
            </button>
          </form>
        </div>
      </main>
    </div>
  );
};
