/**
 * Centralized Environment Configuration
 * 
 * All environment variables must be:
 * 1. Defined here with validation
 * 2. Typed for TypeScript
 * 3. Never hardcoded in application code
 * 4. Added to .env.example
 * 
 * NOTE: This file may be imported by client-side code through indirect imports.
 * Server-only env vars (like DATABASE_URL) use getters to avoid throwing errors
 * at import time on the client. They will throw when actually accessed.
 */

// Only load dotenv on the server
if (typeof window === 'undefined') {
  require('dotenv/config');
}

function getEnvVar(key: string, defaultValue?: string): string {
  const value = process.env[key] ?? defaultValue;
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

function getOptionalEnvVar(key: string, defaultValue?: string): string | undefined {
  return process.env[key] ?? defaultValue;
}

export const env = {
  // Database Configuration
  database: {
    url: getOptionalEnvVar('DATABASE_URL'),
  },

  // Redis/Elastic Cache Configuration
  redis: {
    host: getOptionalEnvVar('REDIS_HOST'),
    port: parseInt(getOptionalEnvVar('REDIS_PORT', '6379') || '6379', 10),
  },

  // AWS Configuration
  aws: {
    accessKeyId: getOptionalEnvVar('AWS_ACCESS_KEY_ID'),
    secretAccessKey: getOptionalEnvVar('AWS_SECRET_ACCESS_KEY'),
    region: getOptionalEnvVar('AWS_REGION', 'us-east-1'),
    s3Bucket: getOptionalEnvVar('AWS_S3_BUCKET'),
    inferenceProfileArn: getOptionalEnvVar('AWS_BEDROCK_INFERENCE_PROFILE_ARN'),
    opusBedrockToken: getOptionalEnvVar('OPUS_BEDROCK_API_SHORT_TERM_TOKEN'),
    opusModelArn: getOptionalEnvVar('OPUS_BEDROCK_MODEL_ARN', 'arn:aws:bedrock:us-east-1:135808928991:inference-profile/us.anthropic.claude-opus-4-6-v1'),
    sonnetBedrockToken: getOptionalEnvVar('SONNET_BEDROCK_API_SHORT_TERM_TOKEN'),
    sonnetModelArn: getOptionalEnvVar('SONNET_BEDROCK_MODEL_ARN', 'arn:aws:bedrock:us-east-1:135808928991:inference-profile/us.anthropic.claude-sonnet-4-5-20250929-v1:0'),
  },

  // Email Configuration (AWS SES)
  email: {
    defaultFrom: getOptionalEnvVar('DEFAULT_FROM_EMAIL', 'no-reply@example.com'),
    adminNotificationTo: getOptionalEnvVar('ADMIN_NOTIFICATION_EMAIL') || getOptionalEnvVar('ADMIN_EMAIL'),
  },

  // Application Configuration
  app: {
    nodeEnv: getOptionalEnvVar('NODE_ENV', 'development') as 'development' | 'production' | 'test',
    port: getOptionalEnvVar('PORT', '3000'),
    baseUrl: getOptionalEnvVar('NEXT_PUBLIC_BASE_URL', 'http://localhost:3000'),
  },

  // Authentication Configuration
  auth: {
    jwtSecret: getOptionalEnvVar('JWT_SECRET', 'dev-secret-change-in-production-min-32-chars'),
    jwtExpiresIn: getOptionalEnvVar('JWT_EXPIRES_IN', '7d'),
  },

  // Twilio Configuration (SMS)
  twilio: {
    accountSid: getOptionalEnvVar('TWILIO_ACCOUNT_SID'),
    authToken: getOptionalEnvVar('TWILIO_AUTH_TOKEN'),
    apiKey: getOptionalEnvVar('TWILIO_API_KEY'),
    apiSecret: getOptionalEnvVar('TWILIO_API_SECRET'),
    phoneNumber: getOptionalEnvVar('TWILIO_PHONE_NUMBER'),
    messagingServiceSid: getOptionalEnvVar('TWILIO_MESSAGING_SERVICE_SID'),
  },
  // Naily Outreach (dedicated Twilio number + email for B2B salon outreach)
  nailyOutreach: {
    phone: getOptionalEnvVar('NAILY_OUTREACH_PHONE'),
    email: getOptionalEnvVar('NAILY_OUTREACH_EMAIL', 'naily@vietlist.com'),
  },

  // Naily Pro JWT (for verifying access tokens issued by the Naily Pro backend)
  nailyPro: {
    jwtSecret: getOptionalEnvVar('NAILY_JWT_SECRET'),
  },

  // Google Cloud Configuration (Vertex AI Imagen & Veo)
  googleCloud: {
    projectId: getOptionalEnvVar('GOOGLE_CLOUD_PROJECT', 'focused-veld-453000-k8'),
    location: getOptionalEnvVar('GOOGLE_CLOUD_LOCATION', 'us-central1'),
    videoBucket: getOptionalEnvVar('GOOGLE_CLOUD_VIDEO_BUCKET', 'video-generation-vietlist'),
  },

  // SalonGrader API Configuration (email outreach lead sync)
  salonGrader: {
    apiUrl: getOptionalEnvVar('SALON_GRADER_API_URL', 'http://10.0.0.190:9019'),
    apiToken: getOptionalEnvVar('SALON_GRADER_API_TOKEN'),
  },
} as const;

// Type-safe environment access
export type EnvConfig = typeof env;
