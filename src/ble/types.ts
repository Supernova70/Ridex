export const BLE_DEVICE_PREFIX = 'ADJS1_';
export const BLE_SERVICE_UUID = 'e837d9a2-9c49-4493-9547-8e6918a59ca8';
export const BLE_WRITE_CHAR_UUID = '64aecb40-849a-44f1-934f-addc4b316423';
export const BLE_NOTIFY_CHAR_UUID = 'b792a4bb-db87-436a-9066-db63c5fb3f00';
export const BLE_INDICATE_CHAR_UUID = '36e8614b-2ded-45c1-9ad3-c9f59a01f21e';

export type ConnectionStatus =
  | 'idle'
  | 'scanning'
  | 'connecting'
  | 'connected'
  | 'disconnecting'
  | 'disconnected'
  | 'error';

/** Legacy app maneuver identifiers; nav-packet translates these to wire codes. */
export type DirectionChar =
  | 'i' | 'I'
  | 'j' | 'J'
  | 'g' | 'G'
  | 'u' | 'U'
  | 'p'
  | 'v' | 'V'
  | 'z' | 'Z'
  | 'fork-left' | 'roundabout'
  | 'C'
  | 'B';

export interface BleDevice {
  id: string;
  name: string;
  rssi: number;
  isHero: boolean;
}
