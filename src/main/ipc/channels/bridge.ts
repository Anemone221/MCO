import { IpcChannel } from '@shared/ipc';
import {
  checkBridgePermissions,
  connectBridge,
  disconnectBridge,
  forgetSsoLogins,
  getBridgeOverview,
  requestBridgeCharacterAccess,
  useBridgeFor,
  useSsoFor,
} from '../../services/bridgeService';
import { handle } from '../handle';

export function registerBridgeChannels(): void {
  handle(IpcChannel.bridgeOverview, () => getBridgeOverview());
  handle(IpcChannel.bridgeConnect, (_event, baseUrl: string) => connectBridge(baseUrl));
  handle(IpcChannel.bridgeDisconnect, () => disconnectBridge());
  handle(IpcChannel.bridgeCheckPermissions, () => checkBridgePermissions());
  handle(IpcChannel.bridgeRequestAccess, (_event, characterIds: number[]) =>
    requestBridgeCharacterAccess(characterIds),
  );
  handle(IpcChannel.bridgeUseBridge, (_event, characterIds: number[], mapAccounts: boolean) =>
    useBridgeFor(characterIds, { mapAccounts }),
  );
  handle(IpcChannel.bridgeUseSso, (_event, characterIds: number[]) => useSsoFor(characterIds));
  handle(IpcChannel.bridgeForgetSsoLogins, (_event, characterIds: number[]) =>
    forgetSsoLogins(characterIds),
  );
}
