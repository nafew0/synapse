import { Model } from 'mongoose';
import type { IInstitutionInvite } from '~/types';
import institutionInviteSchema from '~/schema/institutionInvite';

export function createInstitutionInviteModel(
  mongoose: typeof import('mongoose'),
): Model<IInstitutionInvite> {
  return (
    mongoose.models.InstitutionInvite ||
    mongoose.model<IInstitutionInvite>('InstitutionInvite', institutionInviteSchema)
  );
}
