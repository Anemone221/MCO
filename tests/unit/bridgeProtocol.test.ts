import { describe, expect, it } from 'vitest';
import {
  bridgeProxyUrl,
  classifyBridgeResponse,
  grantCovers,
  isLoopbackBridgeUrl,
  normalizeBridgeUrl,
  parseCharacters,
  parseGrants,
  parsePermissions,
  parseRegistration,
  scopesToRequest,
} from '@main/esi/bridgeProtocol';

describe('normalizeBridgeUrl', () => {
  it('keeps scheme, host and port, dropping a trailing slash', () => {
    expect(normalizeBridgeUrl('http://localhost:8085/')).toBe('http://localhost:8085');
    expect(normalizeBridgeUrl('  https://192.168.1.20:8085  ')).toBe('https://192.168.1.20:8085');
  });

  it('assumes http when no scheme is given', () => {
    expect(normalizeBridgeUrl('localhost:8085')).toBe('http://localhost:8085');
  });

  it('refuses other schemes, credentials and paths', () => {
    expect(() => normalizeBridgeUrl('ftp://localhost')).toThrow(/http/);
    expect(() => normalizeBridgeUrl('http://u:p@localhost:8085')).toThrow(/user name/);
    expect(() => normalizeBridgeUrl('http://localhost:8085/api')).toThrow(/no path/);
    expect(() => normalizeBridgeUrl('')).toThrow(/Enter/);
  });
});

describe('isLoopbackBridgeUrl', () => {
  it('knows this machine from the LAN', () => {
    expect(isLoopbackBridgeUrl('http://localhost:8085')).toBe(true);
    expect(isLoopbackBridgeUrl('http://127.0.0.1:8085')).toBe(true);
    expect(isLoopbackBridgeUrl('http://[::1]:8085')).toBe(true);
    expect(isLoopbackBridgeUrl('http://192.168.1.20:8085')).toBe(false);
  });
});

describe('bridgeProxyUrl', () => {
  it('hangs the ESI path and query off /proxy/{character}', () => {
    expect(bridgeProxyUrl('http://localhost:8085', 7, '/characters/7/wallet/journal?page=2')).toBe(
      'http://localhost:8085/proxy/7/characters/7/wallet/journal?page=2',
    );
  });
});

describe('classifyBridgeResponse', () => {
  it('treats successes and JSON errors as ESI’s own', () => {
    expect(classifyBridgeResponse(200, 'text/plain')).toBe('esi');
    expect(classifyBridgeResponse(304, null)).toBe('esi');
    expect(classifyBridgeResponse(403, 'application/json; charset=utf-8')).toBe('esi');
    expect(classifyBridgeResponse(420, 'application/json')).toBe('esi');
  });

  it('reads plain-text errors as the bridge’s', () => {
    expect(classifyBridgeResponse(401, 'text/plain; charset=utf-8')).toBe('proxy-auth');
    expect(classifyBridgeResponse(403, 'text/plain')).toBe('proxy-no-grant');
    expect(classifyBridgeResponse(429, 'text/plain')).toBe('proxy-throttle');
    expect(classifyBridgeResponse(502, null)).toBe('proxy-upstream');
    expect(classifyBridgeResponse(400, 'text/plain')).toBe('proxy-other');
  });
});

describe('scopes', () => {
  it('requests the standard set plus only the opt-in scopes already held', () => {
    expect(scopesToRequest(['a', 'b'], ['corp', 'other'], ['a', 'corp'])).toEqual(['a', 'b', 'corp']);
    expect(scopesToRequest(['a'], ['corp'], [])).toEqual(['a']);
  });

  it('checks a grant covers every wanted scope', () => {
    expect(grantCovers(['a', 'b', 'c'], ['a', 'c'])).toBe(true);
    expect(grantCovers(['a'], ['a', 'b'])).toBe(false);
  });
});

describe('parsing bridge responses', () => {
  it('reads a registration', () => {
    expect(parseRegistration({ application_id: 7, api_key: 'k' })).toEqual({ applicationId: 7, apiKey: 'k' });
    expect(() => parseRegistration({ application_id: 7 })).toThrow();
  });

  it('keeps only known permission states', () => {
    expect(parsePermissions({ list_characters: 'granted', list_accounts: 'weird', other: 'granted' })).toEqual({
      list_characters: 'granted',
    });
  });

  it('skips malformed rows rather than failing the list', () => {
    expect(
      parseCharacters([
        { id: 1, name: 'A', account_id: 3 },
        { id: 2, name: 'B' },
        { id: 'x', name: 'C' },
      ]),
    ).toEqual([
      { id: 1, name: 'A', accountId: 3 },
      { id: 2, name: 'B', accountId: null },
    ]);
    expect(parseGrants([{ character_id: 1, character_name: 'A', scopes: ['s', 4] }, { scopes: [] }])).toEqual([
      { characterId: 1, characterName: 'A', scopes: ['s'] },
    ]);
  });
});
