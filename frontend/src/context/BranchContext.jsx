import { createContext, useContext, useEffect, useState } from 'react';
import api from '../api/axiosInstance';

// A client's current FLEXCUBE branch — defaults to their HOME_BRANCH
// (SMTB_USER.HOME_BRANCH) until they switch, which the backend then persists
// (USERS.CURRENT_BRANCH) and re-resolves on every request, the same way
// REPORT_LANGUAGE is never trusted from the JWT either — see
// backend/controllers/clientController.js's branch endpoints.
const BranchContext = createContext(null);

export function BranchProvider({ children }) {
  const [state, setState] = useState({ homeBranch: null, currentBranch: null, branches: [], roles: [], loaded: false });

  useEffect(() => {
    api.get('/client/branch')
      .then(res => setState({ ...res.data.data, loaded: true }))
      .catch(() => setState(prev => ({ ...prev, loaded: true })));
  }, []);

  const switchBranch = async (branch) => {
    const res = await api.put('/client/branch', { branch });
    setState(prev => ({ ...prev, currentBranch: res.data.data.currentBranch, roles: res.data.data.roles }));
    return res.data.data;
  };

  return (
    <BranchContext.Provider value={{ ...state, switchBranch }}>
      {children}
    </BranchContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components -- hook belongs with its context/provider
export const useBranch = () => useContext(BranchContext);
