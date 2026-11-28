import {
  handleWordsApiRequest,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../../server/dictionary/vercelHandler';

export default async function handler(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  await handleWordsApiRequest(req, res);
}
