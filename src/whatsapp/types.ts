export interface GowaWebhookEvent {
  event: string;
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
  replied_to_id?: string;
  replied_to_sender?: string;
  quoted_body?: string;
  // Reaction event fields (event = "message.reaction")
  reaction?: string;
  reacted_message_id?: string;
  // Edited event fields (event = "message.edited")
  original_message_id?: string;
  // Revoked event fields (event = "message.revoked")
  revoked_message_id?: string;
  revoked_from_me?: boolean;
  revoked_chat?: string;
  // Poll creation / vote fields (event = "message")
  poll?: GowaPollPayload;
  // Experimental interactive button / list reply fields (event = "message")
  kind?: string;
  selected_id?: string;
  selection?: {
    kind?: string;
    selected_id?: string;
    text?: string;
  };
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
  content: Buffer | Uint8Array;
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

export type InteractiveButton =
  | {
      name: 'quick_reply';
      params: { display_text: string; id: string };
    }
  | {
      name: 'cta_url';
      params: { display_text: string; url: string };
    }
  | {
      name: 'cta_copy';
      params: { display_text: string; copy_code: string };
    }
  | {
      name: 'cta_call';
      params: { display_text: string; phone_number: string };
    }
  | {
      name: 'single_select';
      params: {
        title: string;
        sections: Array<{
          title: string;
          rows: Array<{ id: string; title: string; description?: string }>;
        }>;
      };
    };

export interface SendInteractiveRequest {
  phone: string;
  header?: string;
  body: string;
  footer?: string;
  buttons: InteractiveButton[];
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
}

export interface GowaGroupParticipant {
  jid: string;
  phone_number?: string;
  display_name?: string;
  is_admin?: boolean;
  is_super_admin?: boolean;
}

export interface SendMessageResponse {
  results?: {
    message_id?: string;
  };
}

export interface DownloadMediaResponse {
  results?: {
    file_path?: string;
    file_url?: string;
    file_size?: number;
  };
}

export interface DownloadedMedia {
  buffer: Buffer;
  mimeType: string;
}
