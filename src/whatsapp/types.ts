export interface GowaWebhookEvent {
  event: string;
  device_id?: string;
  device_jid?: string;
  timestamp?: string | number;
  payload?: GowaMessagePayload;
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

export interface SendMessageResponse {
  code?: string;
  message?: string;
  results?: {
    message_id?: string;
    status?: string;
  };
}
