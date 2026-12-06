// WebRTC client helpers — call signaling + peer-connection config.
// Media is peer-to-peer; the server only relays SDP/ICE via `call:signal`
// (see server/src/socketHandlers/calls.js).
//
// STUN: stun:stun.l.google.com:19302 (default, works for most home NATs).
// TURN: NOT bundled — symmetric NATs / corporate firewalls need one.
// Configure it with env vars (see client/.env.example):
//   VITE_TURN_URL=turn:your-turn-host:3478
//   VITE_TURN_USERNAME=<username>
//   VITE_TURN_CREDENTIAL=<password>
// Without TURN, calls between two symmetric-NAT peers will fail to connect
// (ICE will stay in "checking" and then fail). That is a deployment limit,
// not a code bug — set up a TURN server (e.g. coturn) for production.
//
// Group calls use a full mesh: one RTCPeerConnection per remote
// participant. That works well for ~2–6 participants; beyond that the
// per-peer uplink bandwidth (one encoded stream per peer) becomes the
// bottleneck and an SFU (e.g. LiveKit / mediasoup) is needed instead.
import { getSocket } from './socket'

export type CallKind = 'voice' | 'video'

export interface CallInvite {
  callId: number
  conversationId: number | null
  initiatorId: number
  kind: CallKind
  initiator?: { id: number; username: string; display_name?: string | null; avatar_url?: string | null }
}

export interface CallSignalData {
  type: 'offer' | 'answer' | 'candidate'
  sdp?: string
  candidate?: RTCIceCandidateInit
}

export function getRtcConfig(): RTCConfiguration {
  const iceServers: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }]
  const turnUrl = import.meta.env.VITE_TURN_URL as string | undefined
  if (turnUrl) {
    const turn: RTCIceServer = { urls: turnUrl }
    const username = import.meta.env.VITE_TURN_USERNAME as string | undefined
    const credential = import.meta.env.VITE_TURN_CREDENTIAL as string | undefined
    if (username) turn.username = username
    if (credential) turn.credential = credential
    iceServers.push(turn)
  }
  return { iceServers }
}

export function isTurnConfigured(): boolean {
  return !!import.meta.env.VITE_TURN_URL
}

export function emitCallInvite(payload: { conversationId?: number; userId?: number; kind: CallKind }, ack?: (res: unknown) => void) {
  getSocket()?.emit('call:invite', payload, ack)
}

export function emitCallAccept(callId: number, ack?: (res: unknown) => void) {
  getSocket()?.emit('call:accept', { callId }, ack)
}

export function emitCallReject(callId: number, ack?: (res: unknown) => void) {
  getSocket()?.emit('call:reject', { callId }, ack)
}

export function emitCallEnd(callId: number, ack?: (res: unknown) => void) {
  getSocket()?.emit('call:end', { callId }, ack)
}

export function emitCallSignal(callId: number, to: number, data: CallSignalData) {
  getSocket()?.emit('call:signal', { callId, to, data })
}

export function emitCallJoinGroup(callId: number, ack?: (res: unknown) => void) {
  getSocket()?.emit('call:join-group', { callId }, ack)
}

export function emitCallLeave(callId: number, ack?: (res: unknown) => void) {
  getSocket()?.emit('call:leave', { callId }, ack)
}

export function emitCallHeartbeat(callId: number) {
  getSocket()?.emit('call:heartbeat', { callId })
}
