import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { Resend } from 'resend';
import { AppConfigService } from '../../config/app-config.service';

@Injectable()
class NotificationService {
  private readonly logger = new Logger(NotificationService.name);
  private readonly resend: Resend;

  constructor(private readonly appConfig: AppConfigService) {
    this.resend = new Resend(this.appConfig.getResendApiKey());
  }

  async sendEmail(to: string, subject: string, html: string) {
    const { data, error } = await this.resend.emails.send({
      from: this.appConfig.getMail().from,
      to,
      subject,
      html,
    });

    if (error) {
      // Resend reports failures as a returned `error`, not a throw, and it is
      // the only place the provider's own diagnosis exists — an invalid API
      // key, an unverified sending domain and a rate limit all collapse into
      // the same generic 500 once this method throws. So log it here, in the
      // message itself: the pretty transport's `ignore` list (app.module.ts)
      // drops the `err` field, and a serialised object would vanish with it.
      this.logger.error(
        `Resend rejected email to ${to} (subject: "${subject}"): ` +
          `${error.name} — ${error.message}`,
      );

      throw new InternalServerErrorException(
        `Failed to send email: ${error.message}`,
        { cause: error },
      );
    }

    return data;
  }
}

export default NotificationService;
