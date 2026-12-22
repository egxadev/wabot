export interface GowaWebhookEvent {
  event: string;
  device_id?: string;
  device_jid?: string;
  timestamp?: string | number;
  payload?: GowaMessagePayload;
}

export interface GowaMediaInfo {
  mime_type?: string;
  file_name?: string;
  file_length?: number;
}

export interface GowaMediaObject {
  path?: string;
  url?: string;
  caption?: string;
  filename?: string;
}

export interface GowaMessagePayload {
  id: string;
  chat_id: string;
  from: string;
  from_lid?: string;
  from_name?: string;
  sender_display_name?: string;
  is_from_me?: boolean;
  body?: string;
  media_type?: string;
  media_info?: GowaMediaInfo;
  image?: string | GowaMediaObject;
  audio?: string | GowaMediaObject;
  document?: string | GowaMediaObject;
  url?: string;
  filename?: string;
  mentions?: string[];
  mentions_lid?: string[];
  mentions_everyone?: boolean;
  replied_to_id?: string;
  replied_to_sender?: string;
  quoted_body?: string;
}

export interface SendMessageRequest {
  phone: string;
  message: string;
  reply_message_id?: string;
  mentions?: string[];
}

export interface SendFileRequest {
  phone: string;
  filename: string;
  content: Buffer | Uint8Array | string;
  mimeType: string;
  caption?: string;
}

export interface SendImageRequest {
  phone: string;
  filename: string;
  content: Buffer | Uint8Array;
  mimeType: string;
  caption?: string;
  compress?: boolean;
}

export interface SendMessageResponse {
  code?: string | number;
  message?: string;
  results?: {
    message_id?: string;
    status?: string;
  };
}

export interface DownloadMediaResponse {
  code?: string | number;
  message?: string;
  results?: {
    file_path?: string;
    file_url?: string;
    file_size?: number;
    media_type?: string;
  };
}

export interface DownloadedMedia {
  buffer: Buffer;
  mimeType: string;
  fileName?: string;
}
