import mongoose, { Schema, Model, HydratedDocument, Types } from 'mongoose';

/** In-app notice for one user (e.g. a favorited/planned recipe archived). */
export interface IUserNotice {
  user: Types.ObjectId;
  type: 'recipe-archived' | 'recipe-deletion-scheduled' | 'recipe-deletion-cancelled';
  recipeId?: Types.ObjectId;
  recipeTitle: string;
  message: string;
  deleteAt?: Date | null;
  readAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
export type UserNoticeDocument = HydratedDocument<IUserNotice>;
export type UserNoticeModel = Model<IUserNotice>;
const UserNoticeSchema = new Schema<IUserNotice, UserNoticeModel>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    type: {
      type: String,
      enum: ['recipe-archived', 'recipe-deletion-scheduled', 'recipe-deletion-cancelled'],
      required: true,
    },
    recipeId: { type: Schema.Types.ObjectId, ref: 'Recipe' },
    recipeTitle: { type: String, required: true, trim: true, maxlength: 200 },
    message: { type: String, required: true, trim: true, maxlength: 500 },
    deleteAt: { type: Date, default: null },
    readAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: Record<string, unknown>) => {
        ret.id = ret._id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);
export const UserNotice =
  (mongoose.models.UserNotice as UserNoticeModel) ||
  mongoose.model<IUserNotice, UserNoticeModel>('UserNotice', UserNoticeSchema);
export default UserNotice;
