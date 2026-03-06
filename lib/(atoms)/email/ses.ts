/**
 * AWS SES Email Client
 * 
 * Singleton SES client for sending transactional emails.
 * 
 * Usage:
 * ```typescript
 * import { sesClient } from '@/lib/(atoms)/email/ses';
 * await sesClient.sendEmail({
 *   to: ['customer@example.com'],
 *   subject: 'Welcome to AI-CRM',
 *   html: '<p>Welcome!</p>',
 * });
 * ```
 */

import { SESClient, SendEmailCommand } from '@aws-sdk/client-ses';
import { env } from '@/lib/(atoms)/config/env';

/**
 * Email options for sending
 */
export interface SendEmailOptions {
  to: string[];
  subject: string;
  html: string;
  text?: string;
  from?: string;
  replyTo?: string[];
}

/**
 * Result of email send operation
 */
export interface SendEmailResult {
  success: boolean;
  messageId?: string;
  error?: string;
}

/**
 * Batch email result
 */
export interface BatchEmailResult {
  total: number;
  sent: number;
  failed: number;
  results: SendEmailResult[];
}

/**
 * Global singleton instance storage
 */
const globalForSes = globalThis as unknown as {
  sesClient: SesEmailClient | undefined;
};

/**
 * SES Email Client Class
 * 
 * Provides methods for sending individual and batch emails
 * using AWS SES.
 */
class SesEmailClient {
  private sesClient: SESClient;
  private defaultFrom: string;

  constructor() {
    // Initialize AWS SES client
    this.sesClient = new SESClient({
      credentials: env.aws.accessKeyId && env.aws.secretAccessKey
        ? {
            accessKeyId: env.aws.accessKeyId,
            secretAccessKey: env.aws.secretAccessKey,
          }
        : undefined,
      region: env.aws.region || 'us-east-1',
    });

    this.defaultFrom = env.email.defaultFrom || 'no-reply@example.com';
  }

  /**
   * Check if SES is properly configured
   */
  isConfigured(): boolean {
    return !!(
      env.aws.accessKeyId &&
      env.aws.secretAccessKey &&
      env.aws.region
    );
  }

  /**
   * Send a single email
   * 
   * @param options - Email options
   * @returns Promise with send result
   */
  async sendEmail(options: SendEmailOptions): Promise<SendEmailResult> {
    const { to, subject, html, text, from, replyTo } = options;

    if (!this.isConfigured()) {
      console.warn('[SES] AWS SES not configured, skipping email');
      return {
        success: false,
        error: 'SES not configured',
      };
    }

    try {
      const command = new SendEmailCommand({
        Source: from || this.defaultFrom,
        Destination: {
          ToAddresses: to,
        },
        ReplyToAddresses: replyTo,
        Message: {
          Subject: {
            Charset: 'UTF-8',
            Data: subject,
          },
          Body: {
            Html: {
              Charset: 'UTF-8',
              Data: html,
            },
            ...(text && {
              Text: {
                Charset: 'UTF-8',
                Data: text,
              },
            }),
          },
        },
      });

      const response = await this.sesClient.send(command);

      console.log('[SES] Email sent:', {
        messageId: response.MessageId,
        to: to.length,
        subject: subject.substring(0, 50),
      });

      return {
        success: true,
        messageId: response.MessageId,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error('[SES] Failed to send email:', errorMessage);

      return {
        success: false,
        error: errorMessage,
      };
    }
  }

  /**
   * Send emails to multiple recipients (batch)
   * 
   * Note: SES has a limit of 50 recipients per call.
   * This method batches emails in groups of 50.
   * 
   * @param recipients - Array of email addresses
   * @param subject - Email subject
   * @param html - HTML content
   * @param text - Optional plain text content
   * @param from - Optional from address
   * @returns Promise with batch result
   */
  async sendBatchEmail(
    recipients: string[],
    subject: string,
    html: string,
    text?: string,
    from?: string
  ): Promise<BatchEmailResult> {
    if (!this.isConfigured()) {
      console.warn('[SES] AWS SES not configured, skipping batch email');
      return {
        total: recipients.length,
        sent: 0,
        failed: recipients.length,
        results: [],
      };
    }

    const results: SendEmailResult[] = [];
    const batchSize = 50; // SES limit
    let sent = 0;
    let failed = 0;

    // Process in batches
    for (let i = 0; i < recipients.length; i += batchSize) {
      const batch = recipients.slice(i, i + batchSize);
      
      const result = await this.sendEmail({
        to: batch,
        subject,
        html,
        text,
        from,
      });

      results.push(result);

      if (result.success) {
        sent += batch.length;
      } else {
        failed += batch.length;
      }

      // Add small delay between batches to respect rate limits
      if (i + batchSize < recipients.length) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }

    console.log('[SES] Batch email complete:', {
      total: recipients.length,
      sent,
      failed,
    });

    return {
      total: recipients.length,
      sent,
      failed,
      results,
    };
  }
}

/**
 * Create SES client instance
 */
function createSesClient() {
  return new SesEmailClient();
}

/**
 * Export singleton SES client instance
 */
export const sesClient =
  globalForSes.sesClient ?? createSesClient();

if (process.env.NODE_ENV !== 'production') {
  globalForSes.sesClient = sesClient;
}
