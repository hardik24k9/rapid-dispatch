import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './app/App';
import { createApiClient } from './lib/api/api-client';
import { ApiClientProvider } from './lib/api/api-context';
import { API_BASE_URL } from './lib/api/config';
import './styles.css';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('The #root element is missing from index.html.');
}

const client = createApiClient({ baseUrl: API_BASE_URL });

createRoot(container).render(
  <StrictMode>
    <ApiClientProvider client={client}>
      <App />
    </ApiClientProvider>
  </StrictMode>,
);
