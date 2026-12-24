export interface GowaWebhookEvent {
  event: string;
  device_id?: string;
  device_jid?: string;
  timestamp?: string | number;
  payload?: GowaMessagePayload;
}

interface GowaMediaInfo {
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

export interface GowaPollPayload {
  type?: string;
  poll_id?: string;
  selected_options?: string[];
  selected_option_hashes?: string[];
  resolution_status?: string;
}

export interface GowaMessagePayload {
  id: string;
  chat_id: string;
  chat_lid?: string;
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
  // Reaction event fields (event = "message.reaction")
  reaction?: string;
  reacted_message_id?: string;
  removed_reaction?: string;
  // Edited event fields (event = "message.edited")
  original_message_id?: string;
  edited_message_id?: string;
  message?: string;
  edited_text?: string;
  // Revoked event fields (event = "message.revoked")
  revoked_message_id?: string;
  revoked_from_me?: boolean;
  revoked_chat?: string;
  // Poll creation / vote fields (event = "message")
  poll?: GowaPollPayload;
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

export interface SendPollRequest {
  phone: string;
  question: string;
  options: string[];
  max_answer?: number;
}

export interface SendAudioRequest {
  phone: string;
  filename: string;
  content: Buffer | Uint8Array;
  mimeType: string;
  ptt?: boolean;
  reply_message_id?: string;
}

export interface GowaContact {
  jid: string;
  name?: string;
  full_name?: string;
  push_name?: string;
  first_name?: string;
}

export interface GowaGroupParticipant {
  jid: string;
  phone_number?: string;
  lid?: string;
  display_name?: string;
  push_name?: string;
  is_admin?: boolean;
  is_super_admin?: boolean;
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
