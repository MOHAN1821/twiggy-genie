import { Schema, model } from 'mongoose';

/** One record per imported source, holding provenance + the validation report. */
const DatasetSchema = new Schema(
  {
    datasetId: { type: String, required: true, unique: true },
    sourceName: String,
    sourceUrl: String,
    sourceFile: String,
    sourceCommit: String,
    retrievedAt: String,
    license: String,
    official: { type: Boolean, default: false },
    profile: String,
    restaurants: Number,
    dishes: Number,
    report: Schema.Types.Mixed,
    importedAt: Date,
  },
  { timestamps: true },
);
export const Dataset = model('Dataset', DatasetSchema);
