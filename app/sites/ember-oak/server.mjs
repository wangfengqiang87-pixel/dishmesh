// Restaurant entry points (thin wrappers over the shared restaurant server).
import { startRestaurant } from '../../shared/restaurant-server.mjs';
await startRestaurant('ember-oak');
