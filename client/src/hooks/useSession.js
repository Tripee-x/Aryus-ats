import { useSyncExternalStore } from 'react';
import { readStoredUser } from '../utils/storedUser';

const subscribe = (notify) => {
    window.addEventListener('auth-change', notify);
    window.addEventListener('storage', notify);
    return () => {
        window.removeEventListener('auth-change', notify);
        window.removeEventListener('storage', notify);
    };
};
const readToken = () => localStorage.getItem('token');

// The signed-in user and token as saved in this browser. Follows a sign-in, a
// sign-out and another tab, and is read again on every render.
export default function useSession() {
    const token = useSyncExternalStore(subscribe, readToken);
    const user = useSyncExternalStore(subscribe, readStoredUser);
    return { token, user };
}
