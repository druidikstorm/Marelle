// SPDX-License-Identifier: Apache-2.0
package fr.marelle.app;

import android.content.Context;
import android.content.pm.PackageManager;

final class BuildInfo {
    private BuildInfo() {}

    /** Date d'installation de cette version : le modèle extrait est renouvelé à chaque mise à jour. */
    static long versionOf(Context context) {
        try {
            return context.getPackageManager().getPackageInfo(context.getPackageName(), 0).lastUpdateTime;
        } catch (PackageManager.NameNotFoundException unknown) {
            return 0;
        }
    }
}
