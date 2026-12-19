import type { TowerClient } from './tower';
import { HttpClient } from './http';
import { LocalClient } from './local';

export function createClient(): TowerClient {
  return import.meta.env.MODE === 'demo' ? new LocalClient() : new HttpClient();
}
