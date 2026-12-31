import type {
  TConversation,
  TEndpointOption,
  ImageDetail,
  FileMark,
} from 'librechat-data-provider';
import type { IUser, AppConfig, IInstitution } from '@librechat/data-schemas';
import type { Request } from 'express';
import type { MarkedPicture } from '~/files/marks/image/intake';

/**
 * LibreChat-specific request body type that extends Express Request body
 * (have to use type alias because you can't extend indexed access types like Request['body'])
 */
export type RequestBody = {
  messageId?: string;
  text?: string;
  imageDetail?: ImageDetail;
  fileTokenLimit?: number;
  conversationId?: string;
  parentMessageId?: string;
  endpoint?: string;
  endpointType?: string;
  model?: string;
  key?: string;
  endpointOption?: Partial<TEndpointOption>;
  /** Browser IANA timezone used to resolve local-time prompt variables (e.g. `{{current_datetime}}`). */
  timezone?: string;
  /** Parts of a file marked in its preview, as sent; use `req.fileMarks` for the checked ones. */
  marks?: unknown;
  /** Whether the turn is sent from a temporary chat; multipart requests send it as text. */
  isTemporary?: boolean | string | null;
};

export type ServerRequest = Request<unknown, unknown, RequestBody> & {
  user?: IUser;
  config?: AppConfig;
  /** Server-captured conversation creation time used to anchor dynamic prompt variables. */
  conversationCreatedAt?: string;
  /** Conversation loaded while resolving the prompt timestamp anchor, reused by save logic. */
  resolvedConversation?: Partial<TConversation> | null;
  /** Marks of this message after `createFileMarkIntake` checked them; absent when there are none. */
  fileMarks?: FileMark[];
  /** The picture `fileMarks` are on, kept until its edit is made; absent for any other file. */
  markedPicture?: MarkedPicture;
  /** Passport strategy that populated req.user for this request. */
  authStrategy?: string;
  /** The user's institution as read by `tenantContextMiddleware`; absent for users without one. */
  institution?: Pick<IInstitution, 'tenantId' | 'status' | 'name' | 'chatAccess'>;
};
