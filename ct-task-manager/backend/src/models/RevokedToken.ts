import mongoose, { Schema, Document } from 'mongoose';

export interface IRevokedToken extends Document {
  tokenHash: string;
  userId: mongoose.Types.ObjectId;
  expiresAt: Date;
  createdAt: Date;
}

const revokedTokenSchema = new Schema<IRevokedToken>(
  {
    tokenHash: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: { expires: 0 }, // Auto-delete once the JWT itself expires
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

const RevokedToken = mongoose.model<IRevokedToken>('RevokedToken', revokedTokenSchema, 'revoked_tokens');

export default RevokedToken;
