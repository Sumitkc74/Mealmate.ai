import mongoose, { Schema, Model, HydratedDocument } from 'mongoose';

/**
 * The latest broken links/images check, for the admin link-health page
 * (/admin/link-health). One singleton document: each run overwrites it
 * with the fresh result. Until the first run there is no document, and
 * the admin page says the check has never run.
 *
 * `previousBrokenUrls` is the broken URLs from the previous run — the
 * run only emails about breakages that are new (broken now, not broken
 * before), so an item that stays broken does not re-email every day.
 */
export type LinkCheckItemKind = 'recipe-image' | 'site-page' | 'external-link';

export interface ILinkCheckItem {
  kind: LinkCheckItemKind;
  /** Recipe title, page path, or attribution name. */
  label: string;
  url: string;
  /** HTTP status, or 'error' when the request threw / timed out. */
  status: number | 'error';
  ok: boolean;
  /**
   * True when this item was broken on its stored URL and the run fixed
   * it (a Pollinations image rewritten to its bare form, which loads).
   * The item still shows as broken for the URL that was checked — the
   * next run checks the repaired URL instead.
   */
  fixed?: boolean;
}

export interface ILinkCheckReport {
  key: string;
  lastCheckedAt: Date | null;
  items: ILinkCheckItem[];
  previousBrokenUrls: string[];
  createdAt: Date;
  updatedAt: Date;
}

export type LinkCheckReportDocument = HydratedDocument<ILinkCheckReport>;
export type LinkCheckReportModel = Model<ILinkCheckReport>;

/** The singleton key: exactly one link-check report ever exists. */
export const LINK_CHECK_REPORT_KEY = 'link-check';

const LinkCheckItemSchema = new Schema<ILinkCheckItem>(
  {
    kind: {
      type: String,
      required: true,
      enum: ['recipe-image', 'site-page', 'external-link'],
    },
    label: { type: String, required: true },
    url: { type: String, required: true },
    status: { type: Schema.Types.Mixed, required: true },
    ok: { type: Boolean, required: true },
    fixed: { type: Boolean },
  },
  { _id: false }
);

const LinkCheckReportSchema = new Schema<ILinkCheckReport, LinkCheckReportModel>(
  {
    key: { type: String, required: true, unique: true, default: LINK_CHECK_REPORT_KEY },
    lastCheckedAt: { type: Date, default: null },
    items: { type: [LinkCheckItemSchema], default: [] },
    previousBrokenUrls: { type: [String], default: [] },
  },
  { timestamps: true }
);

export const LinkCheckReport =
  (mongoose.models.LinkCheckReport as LinkCheckReportModel) ||
  mongoose.model<ILinkCheckReport, LinkCheckReportModel>(
    'LinkCheckReport',
    LinkCheckReportSchema
  );

export default LinkCheckReport;
