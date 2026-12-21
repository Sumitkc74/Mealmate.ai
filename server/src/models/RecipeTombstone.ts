import mongoose, { Schema, Model, HydratedDocument, Types } from 'mongoose';

/** _id IS the hard-deleted recipe id: restore suppresses it, like accounts. */
export interface IRecipeTombstone {
  _id: Types.ObjectId;
  title?: string;
  deletedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}
export type RecipeTombstoneDocument = HydratedDocument<IRecipeTombstone>;
export type RecipeTombstoneModel = Model<IRecipeTombstone>;
const RecipeTombstoneSchema = new Schema<IRecipeTombstone, RecipeTombstoneModel>(
  {
    _id: { type: Schema.Types.ObjectId, required: true },
    title: { type: String, trim: true, maxlength: 200 },
    deletedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);
export const RecipeTombstone =
  (mongoose.models.RecipeTombstone as RecipeTombstoneModel) ||
  mongoose.model<IRecipeTombstone, RecipeTombstoneModel>('RecipeTombstone', RecipeTombstoneSchema);
export default RecipeTombstone;
