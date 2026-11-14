import { Module } from '@nestjs/common';

import { HealthController } from './health.controller';
import { HealthService } from './health.service';

/**
 * No TypeOrmModule.forFeature here: @InjectDataSource() resolves from the
 * global forRootAsync() in DatabaseModule, and the probe queries no entity.
 */
@Module({
  controllers: [HealthController],
  providers: [HealthService],
})
export class HealthModule {}
