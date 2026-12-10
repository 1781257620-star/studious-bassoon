export interface BookCandidate {
  id: string;
  name: string;
  authors?: string[];
  publisher?: string;
  year?: string;
  language?: string;
  extension: string;
  size?: string;
}

export interface BookSearchResult {
  books: BookCandidate[];
}
