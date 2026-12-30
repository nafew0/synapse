import { Schema } from 'mongoose';
import { MARK_KINDS } from 'librechat-data-provider';

const imageSizeSchema: Schema = new Schema(
  {
    width: { type: Number },
    height: { type: Number },
  },
  { _id: false },
);

const markTargetSchema: Schema = new Schema(
  {
    part: { type: String },
    paragraph: { type: Number },
    image: { type: imageSizeSchema, default: undefined },
  },
  { _id: false },
);

/** `FileMark` as stored: the fields of every kind, with only those of its own `kind` present. */
export const fileMarkSchema: Schema = new Schema(
  {
    kind: { type: String, enum: [...MARK_KINDS], required: true },
    file_id: { type: String, required: true },
    note: { type: String },
    label: { type: String },
    filename: { type: String },
    target: { type: markTargetSchema, default: undefined },
    /* cells */
    sheet: { type: String },
    range: { type: String },
    /* text */
    quote: { type: String },
    paragraph: { type: String },
    occurrence: { type: Number },
    /* shape */
    slide: { type: Number },
    shapeIds: { type: [Number], default: undefined },
    /* area */
    page: { type: Number },
    rect: { type: [Number], default: undefined },
  },
  { _id: false },
);
