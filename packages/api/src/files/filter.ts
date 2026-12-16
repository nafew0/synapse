import {
  FileSources,
  getEndpointFileConfig,
  mergeFileConfig,
  fileConfig,
} from 'librechat-data-provider';
import type { CodeEnvRef, CodeEnvRefMap, RegexLike, TFile } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';

/**
 * Checks if a MIME type is supported by the endpoint configuration
 * @param mimeType - The MIME type to check
 * @param supportedMimeTypes - Array of compiled matchers (RegexLike) to test against
 * @returns True if the MIME type matches any pattern
 */
function isMimeTypeSupported(mimeType: string, supportedMimeTypes?: RegexLike[]): boolean {
  if (!supportedMimeTypes || supportedMimeTypes.length === 0) {
    return true;
  }
  return fileConfig.checkType(mimeType, supportedMimeTypes);
}

type EndpointPolicyFile = Pick<TFile, 'bytes' | 'type'> & {
  source?: string;
  embedded?: boolean;
  llmDeliveryPath?: string;
  metadata?: {
    routingMimeType?: string;
    codeEnvRef?: CodeEnvRef;
    codeEnvRefs?: CodeEnvRefMap;
  };
};

/**
 * Whether the file's bytes stay on our side: a sandbox copy the model opens with code, or a
 * search index. These never reach the provider, so the provider's MIME list does not apply to
 * them; an archive, which only the sandbox can open, would otherwise be dropped before the run.
 */
function staysOffProvider(file: EndpointPolicyFile): boolean {
  if (file.llmDeliveryPath === 'provider') {
    return false;
  }
  return (
    file.embedded === true ||
    file.metadata?.codeEnvRef != null ||
    file.metadata?.codeEnvRefs != null
  );
}

/**
 * Request-free endpoint file-policy adapter used by Agent execution hosts. Applies the
 * endpoint's disabled flag, per-file and total size limits, and its MIME allowlist to files
 * whose bytes are sent to the provider.
 */
export function filterFilesByEndpointRuntimeConfig<T extends EndpointPolicyFile>(
  appConfig: AppConfig | undefined,
  params: {
    files: T[] | undefined;
    endpoint?: string | null;
    endpointType?: string | null;
    /** Bytes already committed by an earlier call, so a request split across several
     *  sets spends one shared `totalSizeLimit` instead of restarting it per set. */
    consumedBytes?: number;
    skipTotalSizeLimit?: boolean;
    preserveTextSources?: boolean;
  },
): T[] {
  const {
    files,
    endpoint,
    endpointType,
    consumedBytes = 0,
    skipTotalSizeLimit = false,
    preserveTextSources = false,
  } = params;

  if (!files || files.length === 0) {
    return [];
  }

  const mergedFileConfig = mergeFileConfig(appConfig?.fileConfig);
  const endpointFileConfig = getEndpointFileConfig({
    fileConfig: mergedFileConfig,
    endpoint,
    endpointType,
  });

  /**
   * If endpoint has files explicitly disabled, filter out all files
   * Only filter if disabled is explicitly set to true
   */
  if (endpointFileConfig?.disabled === true) {
    return [];
  }

  const { fileSizeLimit, supportedMimeTypes, totalSizeLimit } = endpointFileConfig;

  /** Filter files based on individual file size and MIME type */
  let filteredFiles = files;

  /** Filter by individual file size limit */
  if (fileSizeLimit !== undefined && fileSizeLimit > 0) {
    filteredFiles = filteredFiles.filter((file) => {
      return file.bytes <= fileSizeLimit;
    });
  }

  /** Filter by MIME type, against the type the upload was accepted as. Conversion rewrites
   *  `type`, so screening a converted image by its stored format drops a file the same
   *  allowlist admitted minutes earlier. */
  if (supportedMimeTypes && supportedMimeTypes.length > 0) {
    filteredFiles = filteredFiles.filter((file) => {
      return (
        (preserveTextSources && (file.source ?? FileSources.local) === FileSources.text) ||
        staysOffProvider(file) ||
        isMimeTypeSupported(file.metadata?.routingMimeType ?? file.type, supportedMimeTypes)
      );
    });
  }

  /** Filter by total size limit - keep files until total exceeds limit */
  if (!skipTotalSizeLimit && totalSizeLimit !== undefined && totalSizeLimit > 0) {
    let totalSize = consumedBytes;
    const withinTotalLimit: T[] = [];

    for (let i = 0; i < filteredFiles.length; i++) {
      const file = filteredFiles[i];
      if (totalSize + file.bytes <= totalSizeLimit) {
        withinTotalLimit.push(file);
        totalSize += file.bytes;
      }
    }

    filteredFiles = withinTotalLimit;
  }

  return filteredFiles;
}
