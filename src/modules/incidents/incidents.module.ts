import { Module } from '@nestjs/common';

import { IncidentsStore } from './services/incidents.store.js';

/**
 * The journal of incidents
 */
@Module({
  providers: [IncidentsStore],
  exports: [IncidentsStore]
})
export class IncidentsModule {}
