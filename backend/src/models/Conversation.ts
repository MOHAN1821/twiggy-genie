import { Schema, model } from 'mongoose';

const MessageSchema = new Schema(
  {
    role: { type: String, enum: ['user', 'assistant'], required: true },
    content: { type: String, default: '' },
    toolCalls: { type: Schema.Types.Mixed, default: [] },
    meta: { type: Schema.Types.Mixed, default: null },
    createdAt: { type: Date, default: () => new Date() },
  },
  { _id: false },
);

const ConversationSchema = new Schema(
  {
    conversationId: { type: String, required: true, unique: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    title: { type: String, default: 'New chat' },
    messages: { type: [MessageSchema], default: [] },
    /** provider-specific memory: constraints, pending confirmation, last search… */
    state: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, minimize: false },
);
ConversationSchema.index({ userId: 1, updatedAt: -1 });

export const Conversation = model('Conversation', ConversationSchema);
