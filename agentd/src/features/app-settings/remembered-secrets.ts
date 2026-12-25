import type { SecretStore } from "../../platform/keychain.js";

interface Remembered {
  stamp: string;
  secret: string | undefined;
}

/**
 * The stores `open` gives, with what was read kept in this process's memory, as the Mac app keeps it: on Windows every read starts
 * PowerShell, and a key is asked for with every spoken sentence. A write or a delete forgets it, and so does any change of the stored
 * secret made elsewhere (`SecretStore.stamp`, looked at before each use). A store without a stamp is read every time.
 */
export function rememberSecrets<Account extends string>(open: (account: Account) => SecretStore): (account: Account) => SecretStore {
  const remembered = new Map<Account, Remembered>();
  return (account) => {
    const store = open(account);
    if (!store.stamp) return store;
    const stampNow = store.stamp.bind(store);
    const forgetting = async (change: () => Promise<void>): Promise<void> => {
      remembered.delete(account);
      // Again afterwards: a read that began before the change may have finished during it.
      try { await change(); } finally { remembered.delete(account); }
    };
    return {
      stamp: stampNow,
      read: async () => {
        const stamp = await stampNow();
        const known = remembered.get(account);
        if (known?.stamp === stamp) return known.secret;
        remembered.delete(account);
        const secret = await store.read();
        if (await stampNow() === stamp) remembered.set(account, { stamp, secret });
        return secret;
      },
      write: (secret) => forgetting(() => store.write(secret)),
      delete: () => forgetting(() => store.delete()),
    };
  };
}
