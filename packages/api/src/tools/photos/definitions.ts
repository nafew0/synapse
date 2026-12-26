import type { ExtendedJsonSchema } from '../registry/schema';

export const FIND_PHOTOS_TOOL_NAME = 'find_photos';
/** Photos one call may ask for. */
export const MAX_PHOTOS_PER_CALL = 6;

export const isFindPhotosTool = (toolName: string): boolean => toolName === FIND_PHOTOS_TOOL_NAME;

/** No `maxItems` or `required` inside items: a bad entry is answered in the result, not refused. */
const findPhotosSchema: ExtendedJsonSchema = {
  type: 'object',
  properties: {
    topic: {
      type: 'string',
      description:
        'What the whole presentation is about, in one line with its field and country, such as "automation and jobs in Bangladesh\'s garment industry". A photo from another field is refused.',
    },
    photos: {
      type: 'array',
      description: `The photos wanted, 1 to ${MAX_PHOTOS_PER_CALL}, each for one slide.`,
      items: {
        type: 'object',
        properties: {
          subject: {
            type: 'string',
            description:
              'What the photo must show, in English. For a deck, the slide\'s "subject" from outline.json, copied exactly: the photo is matched to the slide by it.',
          },
          slide: {
            type: 'string',
            description: 'The title of the slide the photo is for, as in outline.json.',
          },
          search: {
            type: 'string',
            description:
              'Two to four plain English words to search with, the most important first, such as "rice harvest Bangladesh", for the same thing as the subject. Write only names with a capital letter. Add the country, last, only when the place matters.',
          },
          real: {
            type: 'boolean',
            description:
              'true when it must show a real named place, building, event or person, or a scene in a named country; false for a general scene.',
          },
        },
      },
    },
  },
  required: ['photos'],
};

export interface FindPhotosToolDefinition {
  name: string;
  description: string;
  schema: ExtendedJsonSchema;
}

export const findPhotosDefinition: FindPhotosToolDefinition = {
  name: FIND_PHOTOS_TOOL_NAME,
  description: `Finds free, openly licensed photos for a presentation, checks that each one suits its slide, and saves it for the slide builder with its credit. Pass every photo you need in one call, up to ${MAX_PHOTOS_PER_CALL}. Use it once for each new presentation, after writing outline.json and before building. Do not use it when the user wants no pictures, or gave their own.`,
  schema: findPhotosSchema,
};
