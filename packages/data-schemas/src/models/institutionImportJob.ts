import { Model } from 'mongoose';
import type { IInstitutionImportJob } from '~/types';
import institutionImportJobSchema from '~/schema/institutionImportJob';

export function createInstitutionImportJobModel(
  mongoose: typeof import('mongoose'),
): Model<IInstitutionImportJob> {
  return (
    mongoose.models.InstitutionImportJob ||
    mongoose.model<IInstitutionImportJob>('InstitutionImportJob', institutionImportJobSchema)
  );
}
