-- Tối ưu truy vấn lịch sử tin nhắn Hộp thư hợp nhất Zalo
CREATE INDEX IF NOT EXISTS idx_zalo_messages_conv_created
  ON public.zalo_chat_messages (conversation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_zalo_friends_account_uid
  ON public.zalo_friends (account_id, zalo_user_id);
