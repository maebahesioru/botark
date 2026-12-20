package com.qybaihe.botark.ui.components

import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.qybaihe.botark.R
import com.qybaihe.botark.model.ConnectionStatus
import com.qybaihe.botark.model.PlatformId
import com.qybaihe.botark.model.SyncedBot
import com.qybaihe.botark.ui.theme.ArkColors
import com.qybaihe.botark.ui.theme.ArkSansFamily
import com.qybaihe.botark.ui.theme.brandColor
import com.qybaihe.botark.ui.theme.dotColor

fun PlatformId.drawableRes(): Int = when (this) {
    PlatformId.META_MUSE -> R.drawable.ic_platform_muse
    PlatformId.GROK -> R.drawable.ic_platform_grok
    PlatformId.DOT -> R.drawable.ic_platform_dot
    PlatformId.HARK -> R.drawable.ic_platform_hark
    PlatformId.HERMES -> R.drawable.ic_platform_hermes
    PlatformId.ANTIGRAVITY -> R.drawable.ic_platform_antigravity
    PlatformId.CUE -> R.drawable.ic_platform_cue
    PlatformId.ORCA -> R.drawable.ic_platform_muse // replaced by embedded bitmap in PlatformIcon
    PlatformId.DS_BOT -> R.drawable.ic_platform_hermes
    PlatformId.TODAY -> R.drawable.ic_platform_dot
    PlatformId.GEMINI, PlatformId.GEMINI_WEB -> R.drawable.ic_platform_dot
}

// Official Orca app icon (stablyai/orca), embedded because this change was
// pushed through a text-only route; decode like bot avatars.
private const val ORCA_ICON_BASE64 =
    "iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAYAAABccqhmAABX5klEQVR42u29eZQkV3kn+rs3IjKzlqx9661636u71UhPSEIWEgYs" +
    "A4IjdAzSWAhhzDP48MYej888/+F3fDzH9pznMeZ5fDwGW4PFmEVCwmaRQICEQBsIG/WiVqtbvXdXdW1ZuW+x3fv+iCVvREZmVUtd" +
    "WUvfD1KZXV9WVmREfL9v/z5AkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJ" +
    "kiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJS0hEngJ5Pq5B4vIUXLs3PFlkvqTlLdxvlS8BYIV/P7LAc0AkAKwqAFjoz/m1BArk" +
    "GvhOJOLnV/paAsDqAoArec1XMxiQVSz0pAEIkDcBDFH/vqY0xQq07PgVAoD4zBu8b9WBAVlFx0+aCHqz11x4sIgLSwBQ9+H9jnL9" +
    "9ddro6OjWmdnpxbvjittpI02O1Bd16/KF65Wq1f8O86f1q/g/foCjwUA5j8evXYQV+Vv67oORVFYsVi0GWNmLpczJycnTQB26Fqy" +
    "iGuJ0LUkEUJ/Ja9XNBCQFX7czQQ76sGEBwGg3XXXXZ3btm1Ljo6O9ieTyYFYW1syoWnDhJABQngCnCapQnsAdHPO2ziHAvAYISTB" +
    "OW/nnCcAHnN+DsIYfBzhnPvP4uvaM4fzT+e52Xuct3Ewxuo+z3l4n8MFfu1zvYdzeCzwM//9nIMF3l/7HrZtN/zMZg9mMzBw8AZ/" +
    "s+797vljzd/POec25zAAXmWMlQFUGWMGB7eZjQrAcoyxrM15AYxVGWMpy7KmTdMsWJaVSqfTc6lUqjAzM1MEYLpCTIUHb/JoZClw" +
    "CQBLI/jhBxWQ3dMK8T/6oz8a3rFjx9a+7u490LRdhPPtANYwxoYYY+0AEsGb0bkRbdv2Xzd6+L8HgLjPHNy/JbzX/s/c99QLfPNn" +
    "UdAD4OL9zTAwuMBRL7wRgOECwEKApO7n4OAsDEqNH/DAKIrvAWPd34sG04BNHslzgY05oMYZr3LwMud8hnM+aXP7lG3aJ6rV6vFc" +
    "Lnfm+PHj067hQgAH2AWrYj5QWFFAQFbgcTYTeM8MtwDggQceGHjPe95zXbI7eZumaDfZtr3LsqwhADBNE3pVh27oMAwDpmnCNC3Y" +
    "tlUn9JwxMEH7+s/OzRS8SQkEoXdu4vDNiRA4iGBQswpCPA88Ap/jCUpjnngMdYASAqOAkIngFRL2OgvG/fs+yC0EsCB8L/E9Ecfi" +
    "P/vnqfa7iPx38JwIpxJEuJMIIe7D4THnb8wAOME5/7lhGM9NTU0dPnXqVMr9FdV9ZvMAwopxDcgK0/rNBJ8DsG699dbuz3zmMzd1" +
    "dXV9iBDyLtM0N9uMoVwqoVQqoVKpQtergtA7D8u2YVuWK/g2bDuk5XnNjPUFn7mvQ2Z4oxg0j+LxwC0codGi76Xw3woAivf3SBCA" +
    "nNcEQbhpBFIcHMS3ZqK+Q6PfDf88SiPXHVYNbcCbfU/vF32gJe7/+RXfzsT9XREMKCGgigJKqXddz3Hgx6ZhfPuNN974+dTUVM4F" +
    "ArJAIOASAK6e8NNQUI66J9/+4z/+49Ebb7zxHlVV7jUM84BpmsjlcigUiqiUy6hUK6hWq9CrVeiGAd0wYAogYFkWLB8AGpj3DU3S" +
    "BVxnHnHGuSNkASbhzT+KLO0t5cJC3Vfi4M6hE3j/aenxE0eK5xVyUfuL/Jo1UHtQSkEphaKonqlyxLLtR6YymW++fvjwRdc9oKHY" +
    "UhgQljUIkBUi+CQk+IrLN/7kT/5k0w033PAJSukDlmWtzWazyGazKBaLKJVKKJdKKFcqKJfLrvavQNcNGIbhC7wX4KoJ9ZVfM0Jk" +
    "ecCKC4B514w4QOALPyWghLqvqWMVUApFUaAoCjjHZdu2/ncqlfqno0ePngcQcz/SDgHBsrcGyAoRfhp6mPfee2/Pfffd96Cmaf+X" +
    "aZjrUnMpZDIZFAoFFAoFFItF/1Eul1GtVmGapqPhOQ+YqFJ4JYWBwXEHqAMGlAoWgQJFoVBVFZzzCdu2//bcuXMPnzt3LgtAC1kD" +
    "bLmDAFnmwk8jtL718MMP3zEyMvynpmn9H6lUCnNzc8jlcsjlcsjn88jn8ygUCiiXyzAMA7btXIdGZqIkSfOCgesOiA9VVV2LgP9b" +
    "uVz+kxdffPFZIVBoNwCCZQUCZJkKv+jrK+7Dvvvuuzs/8clP/mcF+I/5QiExPT2NTDaDbMYx+7PZLHK5HMqVCmzLAudcandJVwkI" +
    "4LsEClWE+IACTVNBQKs2s//HsWPHPjc9PV307lkBCMTYwLIBAbLMhJ820Pzm5z73uZ179uz5vGVZd0xOTSI165j86XQa6XQamWwG" +
    "pVIZtmVJs17SohKlBNQFAUXx3AIFsVgMjNnPzs6m/tPhw4dPui5BlCXAlgsIkGUs/F6E1fzyl7/8rqGhof9ZLpc2TkxcRmouhbnU" +
    "HObm5jCXmkO+kIdpmn4wR5Kk1lgEtcCgZw3EtBg4+IVSqfS7L7300o+FuIC9HEFAWcbCrwCwvvGNb9zb19f3UCaTGb506RKmp6cx" +
    "PT2NqakpTE9Po1AowLZtxzyTwi+phSRWLnolF4wzUEp7YrHYXevWrRu/ePHiq0JcIHzvX3nxwioCgHmF/7HHHvtUR0fH/5idnW2f" +
    "mJjwBX9ychKzqVnouu4HaSRJWjIgYE4tiFMCwcEZQCmJa5r2vvXr189duHDh35crCCjLVPjNxx9//Hfb29v/+/TMtDZ5eRJTgvBn" +
    "s1lf60uStGysgVDFIiFEicVi79mwYUPu/PnzLy9HEFCWUPijgn0KAPOxxx77VHt7+3+fnp5WJycnHc0/OYmpqSkUCgXXB5PCL2n5" +
    "gUBExSfVNO1d69atS124cOHfGoAA6n5rlQOAmOdXROH/6le/em8ymfybmemZ2KQr9N6jWCzJNL6k5Q0CblMTCcoz1TTtXWvXrr1w" +
    "8eLFoyEQuKaCgI3KelUA5kMPPfSuoaGhh1KpVPvlycu+zz81NYlSqSy1vqSVZQ2A+AqLUqrGYrF3DQ8PvzI+Pn7GveeXPA2otFj4" +
    "0cDs53/2Z3+2Y8eOHV/JZrNDExMTmJ6axuSUYwFI4Ze0YkGA1FqnKFXi8Xj81mQy+aPp6ek51NrXEbIIWnaz0yUQ/rAFQO66666O" +
    "gwcP/k2lUhm9fPkyZmdnMT3jpPuk8EtayQDA3GYzy2YwTROEYHRwYOBvhoaGOhA9bo62Mh5AW3g+ooJ/CgD7k5/85B8yxm6bmJhA" +
    "KpXCzMwMpqenUSwWpc8vaUWTP1zGcoDAMEwoqnrb2J6xP4RTHKSEQKBlwt8qF6CR6a8CsL/4xS/e3tPb+1eTly+rXnGPl+pb8ioJ" +
    "SZKuWjwA/twBcA41pr2tv7//FxMTE2c9N3gpXIFWugB1pv+73/3u7nXr1v3XQj6f8Lr6ZmZmkclkwBiLnvPcpFdf8iV/efI5bGb7" +
    "sycsZ+hMItmV/K8bNmzobuAKtET3KS0QfKA+6KcCsP7bf/tvn1ZV9f7x8XGhvHfKr/CTJGm1WQJi5aqqamuSyWT6woULP0MwK8Bb" +
    "ZQW0wgKI6u3nv/eZ3xttb2//bCqVQjrtdPXNzc2hUqks6CtzyZf8FcbnnPlWgG3bsCwTmqZ9dvv27aOoH0veEitAbYH2D4/1UgCY" +
    "t737tk9YlrVmbm4O2WzGH+oRmFgb+rBma1kkX/JXAt8LChJCQYiFRDyxZs2aNZ84derUn6LWORheWrJokyAX2wKInN77mc98ZlTT" +
    "tAcc4c8ik8kgk8k4Lb1SY0j+KuZ7S1YYc4bPmpYJRVEeCFkBpFVWAF1EwY8K/ikArDvuuOPDtm0Pp9Np5HI5ZLNZlEol9wTBnZbL" +
    "/bJKzhF4LfmSv5L5Pgi4roBCleHh4eEPw9lnoTQIBpKVBABRIEAB4KabbuqJxWL35bI55PMF5HM5ZHM5WO4kn8CSh+BAesmX/NXB" +
    "d5fL2K47YNkWVFW9r6+vr0eQy0UX/lYAQLjCyf7Yxz72ds757kw2g0Ihj1w+j7Kr/cUUChfOW22DjeRL/srne7EAZtdWz1FCdm/Z" +
    "suXtcIqDaIT7vGKCgKRJBoCPjIx80DB06ozvLiKfz8MyLYCI2214GA9qQUHJl/xVwOcAbGaDMgpm24Cq0vb29g8CeBrBpTdknljj" +
    "so0BhEt/8f73v39AUZTbs7k8SqUSisUCSqVSMOLPG6/JknzJX0180RWwHCvg9qGhoYGQG4DFDAaqiwwAoglj3/meOw/Ytj1aKHgA" +
    "UIRhGP7JkDeJ5F9L/PAGaqppo+vXrz8wMzPzjCA7LJQSXNYxANIkDcgHR4ZvtW2blEtllNxlnbZtQ5Kka5WYsHkaAGlra7sVwXQg" +
    "mUfGlm0MIGABdHZ2JmIx9e25XA6VSgWVirOss26r7QKgTvIlf7Xwubd12rUEFEV5O4BERDBwRcYAfNPlwx/+8BDnfGexVELFXdZp" +
    "GAaabMxuZkFJvuSvCr4j+BzMrQ0AsHPDhg1DqFUALmpzkNoC4ScA2P6DB7cyxvor7qLOarXq5/6dkcrNin+J5Ev+quRzAJQzMO5b" +
    "AP0DAwNbL126NN5AllaEBRAGAz7Q27ubc06qVR26rjvmP6s1PfHmOCn5kr9q+Ywxd7cAByGExGKx3SELYNGILoKwR1oBiURih2EY" +
    "MAwHAAzDcE9LaHuyN1+d1/4t+SuQD3l+Fsp34gBuLIAzKIqyo4H2x9UGhVYVAsUURdlWKpXggIAB0zT9yal1qOjXA/EQWEr+iuJD" +
    "np+F8Tk497IBHISQrQBiWAWFQAQADhw40EEIGanqOkzThGEYsCLSf7zuX1zylyk/qOXhN7k4+e3a3jz4r+X5a8T3dwzW0oFruru7" +
    "O6JkaSUEAev8/7179yY55wOGCwCmaTrljwgVAEXCm+QvVz4P/cSyLBBCoChKhPfLEZHxlefXdfWZAACKqg4kk8lkLpfLL3YcgC6S" +
    "0IsHzbdu3dpn23aHJ/yWaTlIx5d8L4Kkt0AiANi2je3bt2PdunVgNgtaBbzWDMMbiMG1fiZFK4Bz1tHZ2dmH4KKxRbEE1EX+ZgQA" +
    "TyaTAwDipmnCti2YlukEPHw/KCJlEvB2JH/Z8QUQsG0Lg4OD+IM/+ANMT0/hz//8L2DZFgih7m/wiM7YRvN0rsXzGwQBAhKPxWID" +
    "aMFMwFb0AvBEIpHknMO2LFjufHQGDlIzEupTJnyelIrkLymfg4Nw4gPArbfeijVr1kDXdcRiMZglE4TyeleB1CBEXn/hp4IFAACE" +
    "qMmVFAMgDV4DAO/o6BhibseTNxDRb5hw56QHkNHpDXb/LfnLji+0uDLG0NGZxE033YTOzk4YhgHbturjO67gB7rhnD/ift41en59" +
    "AEDgnKkqGYrwla56RkC9ylo/ygqAoij9fuujCwDeiORaHIDXzVUPpEokfxnxa3rNsixs3rQJW7ZsgaqqmJmZQaVSBSFE0GZBwSdE" +
    "uF2iJulcS+dXtACYZwFwEEL6w3J0tYV/MYKAjYAh4S1GYLYzCSV8EsQ0kZhikvzlxQ8G9pznt73tbRgYGIBhGrhw4YJT4+GmAwPm" +
    "rfhZIZP3Wj2/3nu4UCDknpIEVuBY8KjqJUII6WA2g20z2MwG48z9kjysBEKbESR/ufEDNy1jSCaT2LdvP2KxGNLpNM6dOycEs8RE" +
    "jxA8dBdjEATN3mv1/AasAPgLRDoaydPVTKO0wgKgqqp227bttzy6xQ6BuyloLkHylyE/oLU5h2VZWL9+PTZt2ghVVZHJZDAxMeFE" +
    "/10tHzCBxfJYf4Luwv5+GIH8jxZMk9rxBflc4K+U80sp7W6FfKqtAAAA3eIs9JqvE32SIiFO8pecH9ZWjDHs27cPAwMD0HUdU1NT" +
    "mJ2dBaXEj/H4n+lqfefnNTeWX/Hfjyqs4aF8GfczaOE1MwsBgaU4v4STcEbAAwC+EgEgEK3knLeJk08YZ01/WfaLL0++l7rztFRb" +
    "Wzv279+P9vZ2FAoFvHHyJIrFAlRVEzQ+ETI9cIODAIgXGW/0952/5teJEMxbOMYX+E2I64Z4Xigh9fDR6vNbX0LN2xAuIFhhFoDv" +
    "szDGVCaY/yxQBBTyDxt8lOQvLT+gazmHbVtYv34dNm3aBE3TkM/lcOy118BYLajnu/vCP9xCl2BkvOHf5yEbGW4ajQvNdaEu+yZL" +
    "ZYkLJHXl53w+sV3s84uAm8Rrsrnom4IXMw0IALytDQqlVLVtQfg9B42Eb4QmJ0byl5SPkAlt2Ta2b9+J4eFhmKaJ1Nwczp8/D0pp" +
    "IP0nugKBq+2avISETPSgVNa5HDazwZ2OOVBKoaoqCKW+j2+aph9jUigFVRR/Iy8DdwyPAEIJ4LBk51c4t9x3mVQ4W4Lspoi8TLMA" +
    "Pg0Pj2gAEp7/7wMAansAiLACUbwuXtGJ5C8xH/U5a1VRcd11B5BMJlGtVnHp4kXX/6eB9wVAQKwLAAfmseoZY7AtCxxAe1s7evt6" +
    "MTQ0hNHRUfT396O3pxdt7W2IxWLgblCyUCggnU7jwoULOHfuHKamnHXzqqaCEhosQHbrE6JEtJXn1zvBtW5KDhCSSCQSWrVaNSLk" +
    "66rFBRY9BjAyskkD0OYEAZmbAuQBU5DzeucosFRB8peWD8H8dmfXDQwOYvv27YjHE8hkMjj66quoVCq+MNZZAGIg0PHu64xGzy30" +
    "isW6kl3YsnULbrjhBmzduhXr1q1DT08POjs7EYvF0NbWBs45NE0TxstxVCoVlEolpGZncfrMGfzwhz/EL/7t32BZlt+pKAKS6B4s" +
    "xfkNFAd5ssF5WywW06rVKlZyDABdXV0qB094mr9hBoCE7RvBV5T8JeXz0GAL27YxumED1qwZAcCRyWTw2mvH6vxvz8sTg4e1qsB6" +
    "v5sxBsuyMDQ0hHfe9k7cfMvN2Lx5M4aGhpBMJtHW1gZN0wJWRjNzWt+yBTt37cJ1112H5557Dg899BCKxaLjpvjBQEGl+iEpgoDT" +
    "stjn3/1XrSiKA0BC0zR1MYV/sQEAABCPxxXOeSwQAAx+0Wh0DJtlkr+0/ECwjGPfvn3o6elFuVzG1NQULl0ar/P/a3avIEsCCIi9" +
    "QJZtIR6P4wMf+ADuvPNObN++HQMDA0gmk1BVtbHPHKV5XJ8/kUggHo8jFoshkUigVCrhi1/8osP3RZD4CUPuuwW8HqAW+/ySWoWk" +
    "6w7EVFVVFls+Fx0AKKWUM674FoDwaBaxlbScqFbWyxhDR0cn9u7di472DmQyaZw8eRK5XC44CMQP/oW0f4RFYVkWhodH8KlP/TZu" +
    "vvlmrFu3Hr29PXXCzkPFPOF7KPwexhhMywQhBG1tbdi6davvLlBKg6lFUnNHCcQAdatOMQ9mWsAVzvnKLwRijBHOOQkLf1MEnzcp" +
    "I/lLwedw/PM1a9Zgw4YNUFQF+UIBhw4dgu2MtA4JpWD7EtTzQGDbNvoH+vGffv/38I5bfwVr164JaHyxctSL/EcJvKhgxHVbpmmi" +
    "WCwinU7jJ8/+BJVKBZqmuTEop1uvBlDBWEQrz68Xk6j1WCz+ROCWAICY3ggIf8AHapR0guQvMZ+HKvC8yT9e9d/s7CzOnDkDJTL6" +
    "H4wB1IO+8/o37vkNvP2mm7Bhw3ofILygcc2dgB/p524vSVipiIJvmSYq1SpKpRImJi7j8ccfw/e+9z3fSvGLgLx70TteTwuTxonB" +
    "RSkE4nzBv7/iACC4LFEYERXyMmvI6MWIJX+p+eGbVNM0XHfddUgmkyiXy7hw4UIt/cdrfnQdCES4fLZtY2RkBDffcjPWrFnj8y3L" +
    "gmmavmXOw8ojQvPbzIZlWjAMA7quo1QqYXp6Gj/72c/w1FNP4ey5s9BUzY9TON/V/W+oXsFDPt5Qc5NIUY08v4K6b3b+PXcpkCJf" +
    "wQBAwqaj2KjRCOnCGCj5y4FfG+Zp2zaGhgaxdetWxONxzM3N4ejRo6hWq076L/D7ohsAvwowfIOUSiXMzMwglUphYGAgoPk9Uzzs" +
    "13sPy7JcsLBgmgbK5TIy6TROvvEGfvnLf8crrxzC5cuXQQiBpmqBNGTNzY+qU4AYtfTTBZE6ugmfN4wjRs8DEKsbyTwytfJcACHO" +
    "UQsCApwLeRjilIiLgyMkfwn5oZvUtm2Mjm7EyMgIGGPIZDI4duyYUN9fi6uJWl8o/Q+IAKUUuVwOf/d3fwcA2Lt3L9rb26GqKiil" +
    "Ab/eGyLjWQeGrqNcqSCfz2NiYgJnzpxxH2dx+fIETNOEoqhuPCEYKBRz/gHhd81+Him5fB6bnr8JHcn9giDR4SCtcf9bCwB+lVOo" +
    "pTPcJM2j0k6SvzT8OgDnGBsbQ2+vk/67PHkZE+PjoAoNaHoxxiM+O1qXBMxrRVFw6tQp/MVf/AV+/dd/HTfccAN6erqhqpov7KZp" +
    "olAoIJPJIJVKITU7i6npaczMzGB2dhaZTAa6rvufpygKYrFYyFQnkfdlQPh5g/1+oZYcwhGEyEZlk149ASfij1ywZJ7k+y4yD5Un" +
    "ryIAqPWGi+5AAHFJzZzyZ8eJTWCS33p+aH9dZ2cnxvaOoa2tDZlMBidPnEQunw9E7evy/EFciMj8OHGFVCqFhx9+GI8//ji6u7uh" +
    "ahpsy/L3SHrPThCwVmtAFQpKqCvwwWYgv8svrO3dmzJg9kd59MTNFDBSC2ZygHH3vg3wxcEGJBhHcM9rffyTC1nI4Ii0VqXIWwMA" +
    "qKU3xPLSAOLyiIAhh+QvJV8Qai/9t279Oqiqinw+j8OHD/ut3TwAHrzW+ecVBHESqdk8AaCUglKKcrmMYrHoLI4lroC4ioJS6sYa" +
    "uK9sETLfIWjaRlrfnxUw314KT9vXmegAI/CnIouCXAOT0DGFy4IbKcoW70xoURaA1+Ka4riWcL6YhB0ryV9KvnizOum/bRgcHES1" +
    "WsXMzAxOnz4NhSoIV/yJPr9YEOQILamLcYuzAymlzvtpsGFMtB7CdftR2pJz1AbQuMdACPE7BBVVgaKqUCiFQimI+3ep+1kMwdS1" +
    "9zniM+PeQk8uzPRDXcGSB6reMXhgRwgJJRRCwq+tqhiAMPMMiM4JNx1DI/mt59fiBKqqYt++/ejs7ESpVML58+eRSqXctFpUOi1Y" +
    "C197yaNNgLDyFWYHeFBQM5NDn+I61k4NgAUQgngsjv7+foyMjGBkZAT9/f3o7u5GsiuJZGfSLxPWNA2xWCzQJCRG4r0hNpZlwrad" +
    "zINt24Fn07RgWYabjTBhGiYs23ldrVZRqVRg6AaKpSJy2RzSmTTS6TTK5TI0zc1OkPpdgjBXXRAQshR4BZEH0LZtY2BgADt27PDT" +
    "f8eOHUNV1xGPxRD06+rjAJ7vXAsQunLLI+YARIIBhOlACJjWjDFYplPuOzAwgF27dmHXrl3YsmUL1q9fj97eXnR1dSEei6HNzTB4" +
    "lYBetkEEm0CmwkvHCbECxp2p1l6q0stWeHULYq+LtwjXu98rlQoMw0CxWMTMzAx+/vOf4zvf+Q50w4BCSdCNIASapq0yAAiNAmtW" +
    "cukEWYjkLxFfvEpO+m80kP47evQoaKjHP9zmG5z3U3+tI//F660A/xOFw3Xq/C0kOzuxf/9+3Hjjjdh/YD/Wr1uPgYEBdHR0+Fq+" +
    "UTNRq8kDikI+j9lUCv39/Xj22WdRmZkBJeq8QLgiAcCZER8sB675AbzJbdc8YiL5i8sPpv8Ydu/Zg+7ubpTLZUxMTGBiYiJQ/lsL" +
    "/IUq/0JZgEZBwHDmrVFUjjEbpmlhYKAf73jHO3D77bdj1+5dWDOyBj3d3Wjv6Ag0JUUpInEqdf1KrvqSZc93bxad994TxfcE39AN" +
    "VPUqCvk8CoUCHn/8cUxNTUFV1UAfwOoMAvJaBNavB+DCnDYhXSLWT0r+UvCDN297ewf2j42hs7MT6XQap06dQqFQCKb/xJi7MP3G" +
    "H/nFA6ZHQynnDRCBcw7DMNDX14vb33kH3vPe92DXrl0YGRlBT09PnbksbqGKakFvJsiNj2W+Yw0CiAg4XqygWCxgLjWHrz/ydXzr" +
    "W/8KQui8zXErHgCcIaC1ldGhWHNE9QmX/CXl125wL/03OroRhFLk83m88sortXJdb+8dQUQAMEL9N7L8olJg7nsNw0BbWxtuv/12" +
    "3HXXXRgbG8PatWvR29sb6A70uv+8qkHPR/f8/LCGfqsxqEYCa7ujzCzLCpQsFwoFpFIpfP3rX8cjjzzi1jA0B5LVlQXw68p5aESU" +
    "qz0aLEOW/NbxeWj8tm3b2Lp1KwYGB2DoBmZmZnDq1KmQmS2mEWvjNUTfv9ENzf1a+vqfe4J88OBBfPjuD+PGt9+IdevWYXBw0Bd8" +
    "bxCoF2yjlEJRlFqa7U0I8Fshr3rRE37btmEYBvL5PCYnJ/HlL38ZTz75JBRFcduQQxmOFgr/EmQBeGReN6ATFr4cRvIXme8J1NjY" +
    "GJLJLpTLTvpvbm6ufvqvP/ijNgTTqZQj8wtbqCiAATB0HcPDw7j77rtx5513uqPBhuFNyfJcAsNwZmaqquoIVcgEb3Q/1o0vExwO" +
    "ERSbTR0S0xTc9fO9qcSe+1GtVpHP53H27Fl84QtfwM9+9jPEYrHQohRSFxBZdRZA/eommQZcliSk5phto6+vD7t270YiEUc67aT/" +
    "dN1APB6rMyHqBoDyiIq40C+Fg5E2Y+CM4bbbbsN9992Hffv2YcOGDejo6PDfo+u6X/sfFnxnLwFfQGCTz49F88QHvO9quYLvxRu8" +
    "+oBSqYR8Po+XX34ZX/ziF3H+/HnE4/GICckILE9tpVS0LAjIeETdKedy8s4y5XPOYbnpv7Vr1oAxhnQ6jcNHDoMqJJgjh7Dlpy4A" +
    "2Ow684C2NQwTyWQnPvrRj+KDH/wgtm3bhoGBgdqcANNCpVoBYwyqqtb1IPCIXQJvlcSSYnGtmdeZaAm+vif8uq6jUChgZmYG3/3u" +
    "d/HII4/4E5OjLBAenkDWIJuwcoOACC4/BBaW75STeZaAL1oAjGHXrl3o6+tDpVLB+Pg4Lk9cdst/a+IbqP8XAoCc15ftine8qP11" +
    "Q8eWLVvxqU99Cjff7EwD9rQ+Zwylctkf6x2Px+tdyAhhjwSAiGBjWNhITfLrhNMrMRbNfc4YbDfYVy6XUSgUcPToUTz88MM4dOhQ" +
    "HViFc6LePwlBy63iFqYBGfxxh36+kwTXOgb60cWqcclffH4oHsM5EokE9u3bh/b2NqTTGZw+fRrFYtHPW4uLNcThv+EdAH6HHBFb" +
    "j3nAl7/xxrfjd37n/8SBAwewYcMGX2B0XUelUgEhBLFYLBD8E48VgY+dP8UYZc4HnJPQJGMPED2N7++5cLV+VddRLBYwNTmFJ598" +
    "Ev/yL/+CXC7n+/vhZqJoO79Wa7A6swA8dLHChaC8LkEl+a3kC2+yLAujG0exefNmUKqgUCgE0n8BPzhkBUQH2nhdgJFxDmbbuOuu" +
    "u/CxBx7A3j17MDIy4vNLpRIMw4CmaT4gRE0GbiTkQR4JaXI+DwjU5hfU8vhmYCKRk3Y0UCqVkcvl8PLLL+MrX/kKTp48CVVVgzMJ" +
    "QjM+AkM/eP0UYrIqB4KEgoEkZGbxUD96+PxI/iLyQ5Bg2za2btmKoaEh2JaF6elpvPHGG87kXyC00qI2Uihy/HfEckxmM3DC8ZGP" +
    "fAT3338/du3ahd7eXv9vFwoFMMZ8rd+ow64pEATaeF2XJKLQJ3y8tYCiq/FNE7Yn+G4vgGmaqFQqKBaLOHHiBL75+ON47vnnYZpm" +
    "IMpPiGDih1CARLkEi74OdIkBgIfMzKDphrp+dclvET9C8+3ZswfJZBKFYhHnzp1HOp2uG/7p2cuck0DQDyHtL34+sxkUSvGxj38c" +
    "93z4HuzatQvd3d0AAMMwUCgUQCkN+Pq8bnJRtAsQ5e83E/oo7e9F8T1TX5w4bFmWv3rs4qWLePKJJ/H9738f2UwWWizmdvcJbgap" +
    "N+sJIQEEEDsnifs/ULo6AMCAEURvseZZWBLZaGCE5LeAHyoGtBlDd3c39u7dC03TkM1m8dprx2AYOmJaPGKeXv0MwGBZce06M8ZA" +
    "KMXHP/EgPvqRj2Lnzp1ob28HAF+jeiZ/nTkvpBvni/LXCX1oqEeUCxD28cOCX61WUSlXMDk1iR//+Mf41re+hcuXLzstxfFYncD7" +
    "Cj1Q5BMdCAzHAloj/q2wAIxoC6D+AvJ5wtaSv7j8mva2LQsbN27EunXrQClFei6NI0eOOHXr4mw/1PvUwcKWIAjZjIESggc//nF8" +
    "5Dc+gl27dqGtrQ0AUCwVUSlXmgq/OHBjPsGv0/R+TQLqipNs24Zt2bDsmuBzxmFz5+fVahXlchmzs7N47rnn8K1vfctfhR6Px/06" +
    "BxI6BiLUP9TOV4NSTPAASKzCIGB9HEAWAi0P8tp4xVbbnTt3+um/i5cuOsM/qdJQ4EmjaDu8FDADZxwfe/BBfOSjH8Xu3bt94c/n" +
    "86hUKojH41AUJVDM4zeQcYSyCtEpvHC9c9195pWiwyl08jQ+5wyMBZt3qm4GYnZmBs+/8AKe+O53cfr0aQAQBnkQIaofMvPD1kCT" +
    "+52HA4CrFQDqYv/NijXm61eX/KvGF6c0aZqGvXv3IpFIoFAoOOm/UimY/kOoXNb9LBIyb720r2la+MhHPoJ77rkHu3bu9Fd75/N5" +
    "VKtVxONxf7hGGEjm2wcY1Py1bxPV2uv1GIipvHDXnq7rKJfLmJmexosvvoTvPvldnD7lCL6qaiA0pPG9/0b5+w2ieaRBX4ZXN9Eq" +
    "1dhyAGDiXoAFmKOS3wK+sK7bsmysW7cWO3bsQCwWQ7FYxKFDhyLTf4FgnzAPUBgz7Af23ve+9+H+++/H7t27/QKfXC6HSqWCRCIR" +
    "3I2H0C4JRKX66tN6kb4/EIjoezX64pAa2+awLNMX/MnJSfz0pz/FU089hfPnz7uCr/oz/EjYpCdNtDyJNvydKUkRki4EEL3KwRUP" +
    "ALaAsgijeaAYKLpfXfIXjx++LW3bwhYv/WfbmJqawsmTJ+sWf4ZdgHBswHMrdF3HDTfcgAc//iD27NmDnp4eAEChUPDNfkKIM12Y" +
    "N9b89SZ/xEjtABDA8eMFwQ9sqHar90zT9FeJjY+P45lnnsHTTz+N8XFn3bkv+KKmb+Tr10X5A/W9dc2Yda3YguWyuuoAvIEMXPDB" +
    "hMWRwWh1EPElf3H5UTHC3bt3o6urC8ViEWfPnUV6Lu1Py60L8oUNAUFoDdPEpk2b8OlPfxr79u9Df3+/L/yFQsHPlzda/R0yjAMZ" +
    "gEgT3+tCZNwP6AW1fa34yDAM6FUdhUIep8+cwVNPPYWXXnoJMzMzwmIRBE35CE3vPJOA5kaE8e8Le+MyQHBebwmsCgBAZDtwuASV" +
    "RI+VkfxF5YfN5K6uLuzfvw+xWAzZbBbHXzsO3XC7/yJGfQcGfwiCYNs2kskufPrTn8HBgwf9Cr9KpYJ8oYCYpgULfMTcfp2Qc2Gb" +
    "L6kr0SVwLAi/E8+2wFnEAlG3Uada1ZHNZnDs1WP4/lPfxy9/+Uvk3QUnfumuIKhRQh/U+FEyG93b528gJjXEcr4bWb1ZABaRBYhM" +
    "A9YpJ8lvCd9Nz1qWhdHRUWwYHQWlFJlMBocPHwalQvsqJ7VJvxBXgNfMCO86f+z++3HLLTdj06ZNIIRA13VkMhmo7sCOaJ+/eXVe" +
    "2GwWe+9tZjsLRQBhdj+DZVp+T4G3Mfjpp5/GyZMnoes6NE2LSOdF1OW7KcQocKg3+Zto+ihLjITV/yrPAkSNYY48U5K/SHxeFyP0" +
    "0n+9PT2oVCq4dPEixsfHA8M/a3X/8CcAcR7soPOCfu97//uwdetWqKoKy7KQTqcBwI8nRGn+hoIvmPmccTBmw7Jsd/kHr0s1e5N4" +
    "dF1HsVjE+fPn8cwzz+DFF1/C+PglP7DnVRuSQLSO1OX2gzMN6oWfNNxCFHRhoq6PLwu+7JNWZQFbUAnojmqqBWCaBUEawaXkLxpf" +
    "uA6qqmLPnj3o6OhAPp/HyTfeQKlYhOrO0fcHiEYU/XjRf9M0sX37dvzmb/4mduzYgc7OTnDOkU6nYdsW4vFEQ81PwivEQ//mjMFy" +
    "i3YYs50ZE0BdGs8wDFSrFczNpXHo0CE888wzOHr0KLLZrL8XQMwieH58sGYfgXr+OhAgEVH9hmjLGw/B5sFYjRf+W6XdgCE3gBCp" +
    "pZeYL1bDDQ8PY+fOnVAUBcViEUeOHPGFrO4mD+z/8ywIjngigY9//OPYs2cPhoaGAADZbNaP+AcqQiOEP8rHZ+FIPjjAXDMftaCe" +
    "t3TjwoULeP755/Diiy/h3NlzsGwLqqoikUiElDwJ/LuRvx8l81EpvNoCFOHdC7g+nLR2CtASxAAYwFn9QBAu1KnXpahCfQKSfxX5" +
    "9erIsixs27YNa9Y4yz+mpqbw+onXa8M/6wKAQkeg+1GmaeKee+7BLbfcgg0bNgCAPxbLq5wLThOO0PziYQtTd8TR3sytKvSGgVar" +
    "VczNzeGXr/wSzz/3PI4cOYJMJgNFoVAVDTE1HlGmG8gt1lyYyPLdBWpk3sC/n/f6BC/J6psHwLgfCKxd/NByyroT1yiAJflXh4+6" +
    "9lon/deNUqmEM2fOuOk/GlzKGaGxnQCiie3bd+Duu+/Gtm3bEI/HYZomMpkMKCWBKr9Gwi++Fkd8+1Yk47CZ69sbBgr5PM6cOYPn" +
    "nnsOL7/8Mi5cOA/bZlC9oB7CWp4ELIym2n4+/75BT0RTP6zh9fEy5DwQB1iFQcBghRfxop9ciPAKa5clf7H4wduPMYaOzg6MjY1B" +
    "VVVkMhm89tprMAzDF6RwkE4UBM45NFXDfffdix07dqC3txecc2QyGZim6Zj+jNWmQaE2X08s5vEUg+PHm3XLNfRqFVVdx8zMDF5+" +
    "+WX85Cc/wbFjx/wUnvMQ8vCBehwSkdNvENBbWDC/9j3w1q4P58FcIsEqCgIG0oDe/3h49XP0oIdoc0ry3zo/eANbloUdO3Zg06ZN" +
    "UBQF2UwWhw8fqRv93ShYZxgG3vtrv4Z3vOMdvulfKBRQLBYRi2mBxbABC0DY/ev93JupLwq+Yegol50U3tNPP40f/ehHOH36NDgH" +
    "NE3w7cN5eSJG4BtU69UJPGkcSGm4V+GtXp+aH1WbB7KKLIDADACOgAaonRQS+HdtxKzkX30+r7MAvIk81WoVFy5ewKVLF0EVJVL7" +
    "i69t20Z/Xz/u+fCHsWXLFiQSCRiGgUwm4/uytexPaAefMFiE2TYMV/i9v2Hbth9DePbZZ/GNb3wDp0+fhkIVfxVYnRmPYBluTctH" +
    "VestTNAC/Qg8WI58Na6POEyF+6bJaioEYnZ9SzDCvSqhvDSfJ28t+W+NL2hiVVGwZ/dutHd0oJDP48SJE/7ueq/TjyA6T29ZFn7t" +
    "zl/zo/6cc2SzWdf0j/k5+rqYQwiATEH4neIdG8ViAZcuXcRDD/0vPPvss/6IsMiKPEIihm+QeYJ59eF3Qvi8whf9Pd7K9RH6Ghq5" +
    "ISsbAKKrAKMCKIEZ8w0zqpL/VvnedbAtC4NDQ9i1ezcUSlEsFPHqq6+GAoTRwz4ty8K6detw5513YnR0FIqioFQqoVAouMU+npvH" +
    "QzMCSKD4xwxpfi+dd/jIYfzN//c3OH36NDRN89dpiUIvRvHnDeY1GMddr+19XVz3psW4PmFZ8Cyn0L7TlQkApmn6TRiNfMF5vCrJ" +
    "XwS+9y7LtrFjxw6sXbsWnHNcnryM48ePu8M/vbw2qbMEPMvuve99L7Zt24b+/n7Yto1sNgvbtgMrrwMmdMh6Ngwj0LBjGAaKhSKe" +
    "f+F5/PVf/zXm5uYQ07TgsoyI+Xr1wk/qUn0NTwVpdH7QoKV6Ma5P0EJwDldb+QBQS+Gwugqw8KQWWbDTGn64AnPPnj3o7OxEqVTC" +
    "qVOnkElnQBUSyGsTgsBCD2bZGBlZgzvuuMMfHZbL5VAqlUKlvrxu2o33E9M0YZmmz/cGgj799DP4/Oc/h1LJcUNQp8XFqTv1lXtR" +
    "8k4amvKk6eLUVl2f8CATurp6AVj0RCAetQ7au1y8keKS/LfMr/neHR0d2LvXSf/lcjkcP34cpmUirsTqtJMY/bdsC3fccYev/S3L" +
    "Qi6XA+MMGlXrcv5h8ubse1Fxz+x/+umn8Vd/9TlUqxWnFz/QlCMIdyjo16wph8wjmZwv/fWps2BaNBW4JX8l2KyBQDagmYkq+Vef" +
    "7ykaL/23ceNGbN7spP/m5ubc7j8aqNkIB78YY+jt7cXt77wd69evB6UUxWIRpXIZClXAWK0bjzNW16zj1eszzp2An2WhXC7hxRdf" +
    "xOc//3lUqhUoqlKL05Fah57nHwd9/qCpTxp85wUNRV2i68MFFGplJWBLACAyAxCYFM+FG9NDZcm/2vyaSV7z4cfGxtDfPwDDMHD2" +
    "7Fmn+y+U/uMRufo9e/Zg85bN6O3t9bU/Z8y1Emprs5xeAlbXpccdlABjDKVSCUdfPYbPf/7zzuoxN9gX6LwhJOQKiM9CtR9v5HNz" +
    "8Uwsu+vT3FlZ8VkAVqvl5o2CgDxcEyH5V5kvOpwcteGf7e1tyGazOHHiBCqVqlO8I3SnBdf7cVBKccstt2B4ZASqqiKfz6NcLgd6" +
    "/ANdfJ7nzwHTdIJ+Th0AQ7lcxoULF/C5v/ocZmdnoQrgQ0CCo7URNV47OIB0XvnhaOCCLvH1IfwK3JaVbAGIU1/4PGaT5F9dvpCJ" +
    "sSyGoeER7N692w/gHTlyJBil50HTFNypxR8aGsL+/fsx0N8PzjmKxSIsy/KbfRqNgTdNI5Duq1SqyGQy+Pu//3ucPXvGsTwiTHiQ" +
    "eiBoEtkLLaJZqCW+dNcnXCZPCFldI8Eibwo0HooohXix+LWgl21bGNu7F0NDQ7AsCxMTEzh58gRUqvjpr6jKP9O0sHv3bmzYsAHd" +
    "3d3+QE1Ro3k3tOjGeqO4Pb5l2yiXy3j00Ufxwgsv+Ft/AwIfrogLD9ucp5V2JYFAmLVqYgCGYQRcgNqih3mGVNZFcCT/LfFDQVhC" +
    "CPbt24fubmf45+snXkculwehJHJkm3ftFEXBzTffjKGhISiKgnK5jGq16pv/tWsd9Pu9ehDvPZVyGS+99BIeffRRNNuDQebrjPP3" +
    "BvIVe304n79yYEVbAGHtX+cDSSFtAb/22mYMPb092Lt3LyhVUCyVcOzVY04Bj6KCE17X+utp8ZGREYyNjWFgYAC2bfvmfywWC/Ts" +
    "iwJqusM8KHU0eqVaxYULF/CFL3wBuq672p8EtukgYmGu+HVIlF+/UkEg9IUJVtk8AFEjiKAgV4O1jkQBsSwLe3bvwejoKABgdmYG" +
    "R48e9av/wlt1xbr/Xbt2Ye3atejs7ES1WkWpVKqtHuf1eswz/b0loqZpoJDL4R/+4R8xPj5eX54LcS4+iRZ6cTvxqrg2odXnq3Ez" +
    "UDgX7N2PobUVdago+VeHj1AE+rrrrkNfXx+q1SreOHUKU9NTfv5fnPHvzwGEM8zzpptuwvDwsG/+67ruLA0Vgrye9eA1+YiKoFKp" +
    "4MnvfQ/PP//cvPdNWL7DcQVvu9RKvz6e0Af3AqymLEDI/w9iX7M4jeRfLX4NiG10dXXhuuuuQzweRyGfx2vHXoNpmEKQUFjOiZof" +
    "Pzw87NYNOJV/Jdf89608xvx5/M4cPzOwUqxSqeD48eP453/+Zz/QRQKdfJhH9fGFxtBW4PWpnfNWZgFaUwnI6ysB/cYgNyodgAZh" +
    "bqDkXw1+zeoyTRP7xvZhy5YtAIBsLocjRw5FrPsOmfKWiZ07d2JkzRp0dnaiUqmgKET/xbFvzr49Z2y397neToB//Md/RC6Xi/B+" +
    "vTEYzddi1dLHfJVdn2AkgGCVxQACqcC6u4zX760IF7FI/lvgB/3mG99+IwYG+lGpVHDu3DmcPXvOb+CpWZ/BqT+UKnj722/E4MAA" +
    "VFUVzP/gXj/nejvVgn7wkDFUq1V861vfwuHDh+eLgdWtzq0z/esmSa2C6xNwC1ZTIZAZnQUIZANCu+w8tJT8N8/3NTPE4h8LIyMj" +
    "uP76tyGRaEMun8exY8dQqVQCAhj21GzbxuDgIMbG9mFwcBCmaTrRf9e/dxZ1MP/ZS/l5pFerOHbsGB577LEF+owkLC2BIOOqu35i" +
    "4ZLnCxEghlWwHdiEGXQBQp5b1EkKTq6V/DfDD2gaVwFZloU77rgdW7duA+DM7Tty9KigpITpvILWsm0bO3fuxNq1a5FMJlGuVFAq" +
    "lfz+ArGwy7P2KKUghPjjwR566CEUi8VAjMtv7AnvwhPalkm41LeuQWl1XL/ICOjiy3/rgoC1XgBen/ZoHCWR/DfF54JwOizTNDEy" +
    "MoJ3v/s9WLt2LQqFAqanpnDi9dfduvxGoUNHOG+44QYMDQ1B0zSUSyVUq9Va6S8Lbubx7l/mmv7f/va38eqrrzaz+cNzMwMCwvnq" +
    "vn4c4aYrsrrSgCy0ohmRzRJSiK82CNTKfm1omoYHH/wExsbGoGma2/v/GrLZbCD/74GBl7xizEZ/fx8OHDjgm/+lUgmmaUJVa33/" +
    "cP8Od5uFAAJdr+LEiRN4/PHH579JSEjqQ4M3+Wq/fgIIE9K6mYCtywKwoBvAl6bycXVSyJcUYy2GYaCzsxO///u/j/e//33YsWMH" +
    "ZmdnUa1WceTIUSGyLmz2FT6YMYbt23fUzP9yGcVi0R3zFiz39br8CCEwTRO5XA5f+tKXUCgUom/4pl/pWr9BVt1iECbcaF6rGQEn" +
    "tfVVzuYk7i+uIHgLfG8Bw5vlv9W/v9h8f8FEdMOLZ45v27YVn/nM7+KWd9yCfWP7UCwWkcmkkclknO4/wduGv/mXi+vq8ba3vQ0j" +
    "IyPQNA2pVAqVcsUP/nnX19vg400N0nUdP/jhD/DKK69EyD5xAv20Oah5izRW5PW5Qn54KeqqKwVmXjVgGOV5CPN5IET45vn8LfKx" +
    "zPmCJeVYj7X3eub5r7/v13H/b96Pffv3YdfOXc7K70uXYNsMJ06cwPT0tBCICm385c5184qG+vv7HfO/WIJhGlAUxTf/PdNfVVU/" +
    "8Hf+wgU8+sijDQ0WQkKebmj3YGAZx0q8PlfE5+EwyOqzAJjQBeg9gksmeWBxpbdIIZJPeGCZguizNnK0yHwuWOgfgc+/0uO7ivyw" +
    "hEQN+eBCtJ4xhk2bNuH+++/HO9/5TuzcuRPr169HoVDAmTNnYBgGTNPEkSNHInb0oVbX74LBtm3bsGHDBnR1dTnmf6lYN9zVifor" +
    "IIQ4FYKlEr788MOYm5u7AuNWOBNCPcJin9/lwK/NXeAL9ZBWDgB47cDibLhwEJBHx39R384d7B6siyPweiR1ako8Ezf4eYQjAnmb" +
    "fP5Cj+8q8+sCe4EV3U6WxbYdbf2BD3wAd911F3bt2oVt27ahvb0d6XQaExMTKJfL4Jw76T/f/IcAAvCHf3p//MCBAxgeGUE8Hkc6" +
    "nUZZMP85uO/3e51+hmHg+eefx4svvnhFvm7U0Nw3fX+sMH6YTVo4FqyF24GdjkAxDejfaETQ0eEJDwF+MHrICYmoeIsIJnEEP1sU" +
    "/AYzI7ylEIEVZlH74a7o+Bfy/YKfXz80pXa0Xs49kUjgjnf9Cj58993Yv38/tm7diqGhIVSrVVy+fBkzMzPOrD1Vhc0Yzp49iwsX" +
    "LkQG3lxPFZxztLW14frrr0d/X59T/FMqwTB0UOpU/3mpXUVRQCmFaRqYmZnBV77ylUAPwPwRzLDmJ4t0fpcnvy7LSbDKYgC8livm" +
    "EQjfqKwzrJEjPth3B8LuRV3QyRsr3aw7ww1O+YEbhlCXVgO0uKLjX8D3400i47xmdsdiMdx444340Ic+hOuuuw5bt27FunXrAACp" +
    "VArpdBqpVArVatVZrgHAMk0cPnzYz9dHyaIXp928eTM2bdqE3t5elMtllIpFR7AJdcaD2bazrcdd/a3rVTz22GMYHx9vou8jtkFF" +
    "dPkt3vldhnwsXVqsdfMAQu3AV7RHgQO8gWQwuzZnQFEUdHR0oK2tDZqmuTeljkqlgkq1CohaiRDQiH5TTmpDMAn4vLldIr4/ZF2Q" +
    "hl/IE2YSWtfNmwYrvEh7IpHAjTfeiPe///04ePAgNm7ciPXr1yMWiyGfzyOTSSOVmkOhUABjzJ+1Z7tjuI561X+NM4oAgH379mF4" +
    "eNgx/zMZp/rPa/xxzyWlFJQQ6IaOY8eO4fvf//7Cs1vCkkzO3dZY0tglaHI6VzS/vkJ2tQGAzQI5Y9H0aRak482Ciu4N2NnZie3b" +
    "t+P666/H5s2bMTQ4iGRXl1+kUq1Wkc/nMTs76869O4nTp09jdnY2oAX9nfE8eBP6XCJuNCaRQbnwgommIQQB2cRpscQzGd0d8l4K" +
    "FQC6u7tx66234ld/9VcxNjYWEPxCsYDp6Wmk02lks1lYlgXqamoPqGzbxsTEBE6dOtUsYuvcGKqK66+/HgMDA37rr67rdVF/Siks" +
    "y0I+l8fDD38Z1Wp1gQZ/uNSX15X6Xsn9sdL54OHVYKvNBeCsvhqQzC/s8ExyXrMmCCHYsWMHbr/9dhw8eBCbN2/G4OAg+vr6Atqf" +
    "MebPoa+49euFQgEzMzO4dOkSTp06hSNHjuDkyZPIZDJ1o6XENdA1IRV32vM3kWtojvLMdW08oSeEYNOmTbjjjjtwy823YMfOHdiw" +
    "YQOGh4ehaRqKxSKmp6eRyWSQzWZhGM6ADq9Lj3PuX2TbtnHkyBGUy+V5r9no6Ci2bduGnp4ev/jHsm0orrlPKYVCFT/Q+6Mf/QjH" +
    "jh1bYMhv4Zpy3vtjNfDrBoKuJgvANF1h5H7hSE2kPAe7lt4LFLcIJ8jT+AcOHMAHP/RBXP+26zE6OoqhoSH09PRAURRYlgVd16Hr" +
    "OmzLAnMDjZqqIt7Tg77+PoADW7dswb59+1AqlZBOp3F5chJnTp/G0VeP4tWjr2J8fLyuo8073OYi7E3QqQ/2uIW1gWCQCGxhv7e/" +
    "vx/XX389brnlFkfbj27EmrVrMDDQD4CgUCggl8shm826gm/4gBFOtdZ8dL0u+t+IxsbGMDw8jEQigZmZGWfyr1DwoygKqEJhmiYu" +
    "jV/CNx79xpuMEPPAxizixnMcNyr6/lh9/PD1J2hRkW4rugER3A4smjoRNnN4Roo3PKSvtw//4Tf/A97znndj8+Yt2LBhAzo6OqDr" +
    "OgqFIkqloj+h1ks9egKhqio0TYMW0xDTYojFYkgmk+jt7cHIyAi2bt2K6w4cwHvf+17MpVK4cPEiTp06hePHj+PkyZOYnZ0N7LGb" +
    "F+t5zbzlAT+3cTAopmkYHBrCgQMHsH//fuzatQubN23C0PAwhoaGkEwm3c66rOvnZ1AoFJyefACgziANMfrumelwm3bm5uZw8uTJ" +
    "+bU0ITh48CAGBwf9uf/VatW/fppr+nsu1iNffwRz6bkrivlHzoQUz2/4XK1mft22rJbJfyuDgMwHAX/ZJDxFySMDpB4q7t+/H7/z" +
    "O7+D66+/Hjt27EAymUSxWMTExATy+Tzy+QLK5RIsy3L+FoL7LbxBkwqlUDUNsVgM8Xg88BgYGMDw8DBGR0exe88e3HLLLcjn85ib" +
    "m8Pk5CQuXbqEixcv4sLFC5i8PIl0Oo1KpVKX7mqc5ahRIpFAd3c3RkZGsHnzZmzdshUbRjdg3bp1GBocQv9APwYHB9HV1QUAKJfL" +
    "uHz5MgqFPLLZnD+J19f4ALjNGgiz8/1txnDs2LGGxTkirVmzBnv27PGj/4VCwf97lFJQRQEhFKZl4pVXXsFPfvKTK9L4CAwbJXXD" +
    "Pjwni/i1M8KU4lXJr7/5WyT/rasDqOsHiCiN9G8B4Qfvfe978clPfhIHDhzA1q1bUa1WMT4+jnQ6jXQ6g2rVFcLQRplwvZy/l840" +
    "US6XHUBQVMRiGuLxOBKJhP+cSCTQ2dmJdevWwbIsVKtVJw1WKqFcLiGfLyCTySCdTmNubg6VchnlSgX5fL4uvcY5R2dnJ5LJJBKJ" +
    "BHp6ejA4OIC+vn709vais7MT3d3d6OrqQmdnJ2KxGEAAvapjdnYWpVIJ+XwehUIB1Wq1tlbLj69EzMT3rEy3rYxzZ/uu1/wzH+3Z" +
    "swfDQ0Nob2/HrGv+e7EXhSpQFAW2bSGbyeArX/lKdEpxgSAQVRDDIzoAw0M1Vh1/iXqfWhYErM2MF6K9QeivM6/vuecePPjgg9i7" +
    "dwyjoxswl05jdmYG09PTfkeaLwycgfEruQc5GDNgGDpKpSIoVaCpKmKuReABgWctdHZ2+ttrvEUXpmnCMAz/34ahAxEz3SmlSCQS" +
    "UBQFbW1tAcuDUgrGOUzDQLVSRSabQaXsBCxLpRIqlYowWdfRluERXFGA60XyqTuxt1Ao4Pjx1xZ0bg4cOICh4WGAcxTdY/ALfhTn" +
    "HFiWhR/84Ad44403rlwhiBnPYG0WfNUYCg2uZn6U8K++ZiAm+v+8+SIHAPfddx8eeOABHDx4EH19fZiamsLk5CSmp6dhGEZwZr1Y" +
    "TdXkM/3hkxHjphmzYFkWKu6gC0VRnLiB5lgIHhB4P1NVFW1tbejs7HSKYdzjcTbrRky5QW1FmmdVFAoFmIaJql5FtVpFpVKFrjsx" +
    "DMuy3Jp8BJZ0LCRX7M3VJ+5UHsYYzpw5g8uXL8/7u319fdi/f78T/a9UUCgUYBgGqKv5vWDrxYsX8c1vfvOt2IURzTGI8J8jrLpV" +
    "yA8MBCGrrRS4rhGo+fvvvfdefOxjH8PBgwfR29uLy5cvY3x8AqnUrG8C84glkFfSQy6ulQ6jrldnIAINpRSqqkJRFD+o6D1TQkEV" +
    "6ufFw59nMwbmZiVsy4ZhGr4FYVkWTMuqDU0JjcFayPdyavGpP4aLUgpCCaibDrQsC0eOHPEj+M1o9+7dWLduHbq6upBKpfziH1VV" +
    "/LXh1WoVjz76KLLZLCRdPSLimvPV1gy00Nrwe++919f8PT09mJiYwPj4OGZnZ0PLJ3l9sO0K3dCGnYPCFfA+Wxx3FdC0AkAEFlwK" +
    "zjiHMxVJPPZw/3djH1iwld2WXVHgox6BGIE7pPP1119f0HnZt38/BgYGABAUi0WUS87ab1H7Hz58GD/96U+lxC4KCpAAGKwSF8Cx" +
    "89g8gvqhD30IDzzwsZrwj0/g0vglpFIpN4AYTA829C+9CCuigmO1TD5pYG7xeeZP+dtyhGNwtOtCy1qiLKTom8EbEU2VkKArChRK" +
    "XS1fO1rGObi7jkvXdWSzWRw/fhynT5+e9zg6OjpwYP9+d2OQa/6bBuLxuN//n8vl8LWvfvXKA3+SFmgF1Fw4ze3fWAUuAHMDV7zh" +
    "zX7bbbfht37rt/C2t12Pnp4ejI+P49KlSwHNvyCN72nsZtEn/58E4F4GYeHCyxv1CJCazid84dtd/DJkX7sTt5qPglLSUMNzzmFz" +
    "BmbZqFQqSKVSuHDhAi5evOhbTlPTUyjkCws6jh07dmDjxo1IJpPI5XIoFAp+HYXT7WfimWeewYkF1BJIeoswsFpcgEZmr0hjY2P4" +
    "3c98BmNjY+ju7sbFixcxPj6BublUnW/e6DP4m86jBDyvgFnuJCrmB4awJUEJbRjR9V6Lz86DuoLv+fBOk424Osv7/pZlQa/qmJ6Z" +
    "wpkzZ3H6zBmceP0ELl684FTsvUnytv6qqopCoYBKpQJN09y0n9NHsODZ/pLe/P24+tqBgxNkRBoaGsJnP/tZ7N+/H4ODgzh16hRm" +
    "ZmZQqVQQjydQm3rDowNib2G3evAkiy19zd6Hxu6DWItAgp5clOAHAYBEghpjDMxmqFQrmJubw6VLl3D69GnfrH8rAi+Spmk4cOAA" +
    "+gcGoOs68oU8bNtGW1sChBDouo5//dd/RTqdljK6yCEA0sKxwC0BADAWqb1jsRh++7d/G3v37kUsEcexY8dQLpfAuFMtFwaMq6/9" +
    "3xrSemM0XfUc+dlexsI/zrq0niDojMG0nLl7uWwWMzMzmJyawsT4BE6fOY3x8fHAco2rSZs3b8bWrVvR3dWFYrGIYqHoBv5U2LaN" +
    "1157DT/84Q+lhC6y/x/1etVYAGEZ6e3txcZNG5HJZJDP5wECqIpaqxYk4f109KoKvyiUtRQsEYqW5pX+QL+Cl+kIbMqxvUWZFmzL" +
    "guUWDem67tYCFJHLZZHJZDA3N4fLly9jamoK6XR63tbaq0ljY2MYGhpCLBZDLpdDtVr1g1ClUgmPPPJIYNW3pMVR/75DSlbdWPD6" +
    "jUDT09P4w//8hxgZGUF/fx+SSacclioKVLcQR1VUUKWWhvKCYL7ZLCy9rFnlEU2nnLgJgKArIgq8qIm9AZueCW4z2599703C8WoF" +
    "vHy+9/By/H6eX6ga1HU98N7lEE0nhGC/G/03DAPZTNa5OVRH+7/wwouNl3pKuvrxv9VUCGTCFGYA1GvVQqGAQqGAZjMqJC0urVmz" +
    "Bjt37kRvby8KhQKKpQK0mDNTIZWaxTe+8ag8SUsAyq2glm8HlrT8yDP/4/E4UqmUY+FQJ/L/ve99HxMTE/IkrULhbw0AAAGfWoLA" +
    "8qN9+/ZhYGAAtm0jk8lAVR3tf/bsWXznO9+RJ2gJhH/1WACu1HMuhX85Uk9PD/bu3Yve3l6k03PQdR2UUui6jm9+85tXLc0oaQG+" +
    "fzAAyFcyAHAB0Rjj3G5QmydpiWnPnj1Yt24dOjs7MTMzC4Uq4Izj0KFDeO655+QJapn8ExAqVIMSatt2YMoLX0kA4H8v0zRtzrkh" +
    "LYDlSV4BlteeDALkC3k8+uijV7DcQ9JVMf1JLcMFAsN2GkwW1RdY9CyAZVkmY6zqyz6RF3u5UCKRwN69e9DT24vZ2VlX4Al+8uyz" +
    "OHHihDxBS2EFuKXgAKrVanXRCy8WPQZgGIbJOa/UBkCQlo49ltSYtm3bho0bNyERj/uzAicnJ/HY44/Lk9P6EIDfC0KcXpLK3Nzc" +
    "ogPAolsA1WrVYow5JW2cC4030h1YDuZ/f3+/0/dfKYPZDN/97neQSqXkyWm9D+D6/u6iVYKqruuLXiW26DEAADYAy/f/pfZfFkQp" +
    "xd69Y+jp6cHcXBrgwOuvvz7/ai9JiyYpta5QCg5iVSqVRY8BLCYAeAPsOGPMqm2/k5p/OdCGDRuwY8d2EEKQy2Wh6zoeffRRf8GI" +
    "pNb7/5QQEOo8FEIsUYZWGgCExuPzCueBzfaSloH5Pzg4iFKpBNM08cILL+CVV16RJ2bJPAB3iKs7yxFABfXT7Zc9AEShFWOM5eH1" +
    "83MJAcuBxsbGEIvHkM1mkUql8Mgjj8iTstQA4OT/vSxAHvXFM1fdGqBXWfgjf845z4pZQCLTAEtKvb292LFjJ/Sq05L83SeewOTk" +
    "pDwxS0iUeC6AGwPgPNtMplZKDMCzAEpcWAsmaWlp165dGBgYQLVaxeuvv47vPfmkPClLbgHUxsBRSmFzuyRYAIsmNOoiCz93EUD3" +
    "F/jIa73ktHv3bnDOUCpV8fWvf72lg0ckNQCA0PBXzrkeJUvLPQYQ+d0AzAUqAaUHsKS+5qaNm6CqKp599lkcOnRInpTl4AKEpj5z" +
    "m8+1QlJa0g1oWdaMP4EHpGVLDyTVUywWw8iaEUxOXpaBv2UKAJRSWJY+04q/e7VdAB7xAGOs6BQ3SFpqsm0b58+fx0svvbigVeGS" +
    "WkOKsHuREIJq1Sw2k6nlHgMIgBtjLMUZ08F5HNIDWFKyLAt/+Zd/KTf7LDO3THF3LyqqCgB6uVxOuRb6ourNVlQCkkqlkuFAuTYz" +
    "n0gUWGIQkLTMAMDV/qqqgCikPDs7m0GtaWbZVwKKBxk+WGLbdoFzPiu2Aco4gCRJNf9fVVVn27SqgYLOTk1NFRA53rpO3palBRDw" +
    "V3RdL3HOp0XEkyRJkuv/uyvnVVVFTIsBINOXLl0qRcnSSnIBRMQyGeNngmaPvPCSJHkAoGkaNFVDLBYD5+wMALOBRb2sASAqWskB" +
    "cNu23vAWeDgWgEQASZIAZy+jpmnQYhpUTYVpmm9EyRCWeS9AMzCgnPOT4E4rkDD1RJKka5oIIYjFHM0fi8VAKeXZbPYkahmAFd0O" +
    "7AOAaZpnATJHwqu9JEm6holSilgsjlgshng8DkWhcxcvXjwbAoBFcwVoC4SfAyDlcnmWEJwiVAq/JEmi+Z9IJBCPx9HW1gZOcOrY" +
    "sWOzCKYAFw0ErnY7cDOfReec/4K6o4+9AYiSJF3L5Gn+RDyBRCIBy7B+UalU9CZydFVdglZkATictkZi2/ZLALjX8BC17luSpGvG" +
    "/CcUbW1taGtrQ6ItAVVVeSaTecnV/myx/f/FdAGiHkq1Wn2VEHLJm3wiXQFJ1zKpmuoCQALt7e2glF46fPj4qwCUJnK07AEgCgQY" +
    "ABiGMcc5f44qit//LLMBkq5VamtrQ3t7O9ra2tHR0QnO+XOnTr3mdWixxRb+xbQAwua//2zb9pOUgFFvACKVFoCka48URUFHRwc6" +
    "OjrQ3t6OWDzGUqnUk1EygxUSBIw6wDAIqLqu/zvnOEEp9QcgyliApGuNEokEOjs70dHRgWQyCYXSE8++9Oy/w+nQ5U1iACuiEIg3" +
    "sgB0Xc8xsMcDE1AkAEi6hohSimSyMwAA1Wr18dnx2VwTC2BF9QKED5gJD8XUze8AmKaKAwCKtAIkXWO+fzLZhc7OTnR1dUFRlelX" +
    "X331O3CCf6KsNJKnFREDgIBi4oOUy+VLAB5RqFI3C02SpNXu+3d1daGrK4lkMome7h5YuvHIyy+/fAm19J/4WNTlIIvdC8BCroBv" +
    "Bei6/s8AmVIUFwQUCQCSVj91dnaiu7sbyWQXuru7oWrq1KEjR/45QvuHXejFcUcWGQAQAQC2ZwUwZn+RerPQaG0emiRJq5Hi8QR6" +
    "enrQ3d2N7u5u9Pb2olytflHQ/nYEAACroBmIC8LvPauVSuVrhOCwZwUoCoWiKJCtwpJWo+nf09PtA0BfXx8oVQ7/+OmnvwYn8m+H" +
    "ZIRjhTYDISJ4wSKsAG4YRt42jD8nlOoOCCigigJFBgQlrSIihKCrqwt9fX3o7elFb28vOjqS+tTU5J+fO3cu78pGWPuv2FLgZlYA" +
    "DyGdkisWXwTn/6AoqusKUCiqzApIWl1+f19/P3p7e9HT24OBgQGYpvEPjz322Iuu7y/KBG+V9m+FBRAVAwi7ArRUKv0tIXhRVR0Q" +
    "8OICsj5A0kqn9vZ29Pf3o7+vD729vRgcGgKl9MUnnvju37ryFzb9Wau0f6tcgCgQsIUHNwyjZBjGHxFCLqmqCsUFAlVxliVKkrQS" +
    "qa2tzRH+/n709fVhaGgI7W1tl15//fU/mpiYKAkWsY0lCADCNT8W3QUSnsOvvYdqGMacpmknKaV3EkLi3ts4AM7lTiFJK4sSiQQG" +
    "BgYwNDToP/f09BYuX7782SeeeOKwK3uW+xABYNHHgLUaAEQQiAIF71nTdf18LBa7rKrKrxJCVC+AAhAJApJWkPC3YXBwEIODNeHv" +
    "7x/Qs9nsf/na1772AzhR/yjhDxf/8NUGAGQey0DVdf21RKItSym9nbi9ws4iIectEggkLXeff3BwEAODA47wDw6if2DAKhQKf/Lw" +
    "ww8/Igi/LTy3XPBbDQCeoPMIV0CMF1AAWrVaPRyPx3OKotzmgYD4TgkCkpYbEUKQTCZ9re9o/iH0DwxY5XL5T7/0pS99GbV8v9nE" +
    "72etBAGl1edpAa4A4EwPOhSLJVKU0tsIIQpcK8BxCTgkBkhaLqQoCrq7u+uEv6+vzyiXy//PQw899L9Ri/gvC9N/OQCAaBFEvU/R" +
    "9erhWEy7qCjKr1BK4zUudX9ZooCkpaV4Io6+vj5f+Pv7+zE8PIze3t5CLpf7L//0T//0KGq5/ijhD+f+WwteS2EtNbEIwu9TdV0/" +
    "HovFjiiKciOlpNuLBhAKf7+YtAYkLYXW7+rq8jV+f38/BgYGsGbNGiSTyYtTU1P/8atf/eoPBLPfQuOo/5Jo/6UCADSIATQCCFXX" +
    "9QuKovxEVdXtCqWjEBaLiINFZWxA0mITpRTt7e3o6+sThH8Ag4MDGBkZgRaPv/Dq0aOffeKJJ45ECP+S5vwX4pMvxd+m7mvqApL3" +
    "rLoP7zVisVhHR0fH7xJCPsUYS9i2DdtmYMwGYwzMtsE4B2NLYk1JWuUa3xvjVevn7/Ibe5LJZNUwjH/89re//T8nJye9zb5WBACw" +
    "CO2Ppbphl7rMLgoEPABQQkCguu9hXV1d71AU9f8GwUFm27BtFwBCD865tAokvfmbk1JoqjO6u6OjA52dnf4jmUyiu6cbvT29UBTl" +
    "0OTk5P/r1vZ7K72sBWj+JRX+5QAAVwIC4rMdi8W6Ojo67gXwSQBrGWOwbRvcAwDOfRDwnsFl4FBSkxvRXVajqRpi8Zi/tMOb3OtN" +
    "8e3qcjR/PBa7XKqW/9cPn/rhIxcvXswjGOyzl7vwLxcAaAYCzYCAALDb2trWJxKJ+wghH+GcjwQsABcIPEtAtApEy0BaCdeeoHvC" +
    "rlAFiqpA02obehPxBOJtcbQl2pxHuzO/P5l0xnipqjplGMY3Dh069PVf/OIX46gt8phP8JeV8C8nABCPhTSIC6ihZz82IADB+wkh" +
    "d3OOvZwLbgDjYDwo/CIIiNYBd34AAR3mvUrh3yHilSW1N9XyngQgHJw7zwBAuBvIJN6v8JZeHuInVgkICf51vtxuFFI7sV4A2A8G" +
    "e/UilICAghAE5k4qiuI/VFWFqqrQNC0AAPF4HIlEHImEI/idnR2IxWJQFPW1arX6r0eOHHlSEHyE/Hsr9Lwsov0rAQCagUDYGggD" +
    "gXch7Fgs1hWPx69XVfVOQsg7OMdGoF77R4KAKwKuRAfTixzghEdOaW8GEXUjzghxZJ4IokdCohj6N4h4Ykjgd2sCEf7s2ueQwJvc" +
    "9zU4xvr31sqwowQw6jsGj7EeZkACR4/QCZn3c4h3/NTtFiUEVMgIUX8FPQV1N1A5D8WfOhUAAFWDFtN84W9ra0MikYDbnn7Btu0X" +
    "06nUUz99/vlfTk1N5cX7LULwm2n9ZSX8yxEAwiDgPZSIZyUCFDy+DYBomtbX1ta2V1GUmwDcAIJt4BjwBD4MAA3dggZCvhDXwddQ" +
    "cG5UQkJC5t7MAe0lCql7g5OQtgtoPdSappy3Cz8Tftf/3IjPifxdAZAIaseHiPeJ3yn4ncMgJgKcCFI1YQ9o+BAghb+7/3DBgHhg" +
    "QKm7gZrWWwCqCs0Vfk/rq6rqvScF4LRlWf+eTqd/fuTIkddOnTqVdoXWM/XtCGH329sjnvlyFP7lCgCNQCBsDYjuQaPXEJA3nkgk" +
    "BmOx2EZK6Q5CyDZC+BbOyRAhGOAcbYSQRCPBr3MNFgAAdQIYErTIf3uvId7g8Hco1tU/EAJnu5pn7nqfubBHDZRIHaD4DwE4vGMD" +
    "CR8Lan/XE+YmwHXlzwTEtRRISNsHBN0Xflo3cr5mGZAqgIpCaYpxPsMYO2ua5uns3Nwb5y9dunDo0KFZALpwzwH1QzsavQ7n95et" +
    "8C9nAAgfG2ngFpAI4W/0QAgQCABN07R2RVGSlNIeRVH6CSEdlNJBAH0AEoSQdgBdALoIIW2ccwWABiAOQhLgPEFAYiBcAXdceYIG" +
    "Wqqh8ARvaBC42oxGvp9ST/Bp3e/Wf54LJhG8Zr8XBQyRAAIColDQ8Ht9K4YA1OMJIOG9Fi2KAGA476Ggzu8HQYEDsCmlBoAqgCrn" +
    "XCeEmABsQkiFc55njOUtxsoAqrZppquGMWsZRimfz8/NzMxkZ2dnCzMzM2U4zTk8JPCIEOrwI+zfN5vnx5e7kGGFWQNRQBB+kCbP" +
    "JBTnaoTUUb9HHeyAyjnXNEDhqnrF05U0TVvwe1UVQsyz4SdiIR+pQp3/o5yPgwbtCr6R6h7nm6MrOR+2bTPbtm1d181yuWxlMhkT" +
    "0fP02Tz3Uvj6sybPrIFvH6Xx+XIW/JUEAI2sARItmJHAQBoIv3gT0Ii/Md+5kvnD5XsfN1pUK2p3NBDcRkDCmvD5StH6KxEAohC8" +
    "GRigicYnTUCg0XOz1yv1XK504vP8LOp11PN8j6jc/Xw+Pl9pArWSEX8+jS6FX4LAWwWB+SyGFWsRrvQblzQw20kTf6/Z60YAsJB/" +
    "SyBYPoLf7N+NAKDR6/net6JdwdVyw0YJZzNwuFKBJws8bxIAlg4A5gOBKwGERkLOF3gcEgCWGRgs1KSXpv616xrM5zKsGqG/lm5o" +
    "cgUA8WZ+V9LKdRFwBQLOryUBwTUICgs9HxIAVraLsBA+l8Jw7ZI8HxIgJEmSJEmSJEmSJEmSJEmSJEmSJEmSJEmSJEmSJEmSJEmS" +
    "JEmSJEmSJEmSJEmSJEmSJEmSJEmSJEmSJEmSJEmSJEmSJGk50P8PIVk84f84yD0AAAAASUVORK5CYII="

@Composable
fun PlatformIcon(platform: PlatformId, size: Dp = 18.dp, modifier: Modifier = Modifier) {
    if (platform == PlatformId.ORCA) {
        val bitmap = remember { decodeBase64Image(ORCA_ICON_BASE64) }
        if (bitmap != null) {
            Image(
                bitmap = bitmap,
                contentDescription = platform.displayName,
                contentScale = ContentScale.Fit,
                modifier = modifier.size(size).clip(RoundedCornerShape(size * 0.26f))
            )
            return
        }
    }
    Image(
        painter = painterResource(platform.drawableRes()),
        contentDescription = platform.displayName,
        contentScale = ContentScale.Fit,
        modifier = modifier
            .size(size)
            .clip(RoundedCornerShape(size * 0.26f))
    )
}

@Composable
fun BotAvatar(
    bot: SyncedBot,
    status: ConnectionStatus,
    size: Dp = 40.dp
) {
    val palette = ArkColors.current
    val shape = RoundedCornerShape(size * 0.32f)
    val decoded = remember(bot.avatar) { decodeBase64Image(bot.avatar) }

    Box(modifier = Modifier.size(size)) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .size(size)
                .clip(shape)
                .background(
                    Brush.linearGradient(
                        listOf(
                            bot.platformId.brandColor().copy(alpha = 0.14f),
                            bot.platformId.brandColor().copy(alpha = 0.04f)
                        )
                    )
                )
                .border(0.8.dp, palette.hairline, shape)
        ) {
            when {
                decoded != null -> Image(
                    bitmap = decoded,
                    contentDescription = bot.name,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.size(size)
                )
                !bot.emoji.isNullOrEmpty() -> Text(
                    text = bot.emoji,
                    fontSize = (size.value * 0.45f).sp
                )
                else -> PlatformIcon(
                    platform = bot.platformId,
                    size = size * 0.64f
                )
            }
        }

        val dotSize = (size * 0.22f).coerceAtLeast(8.5.dp)
        Box(
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .offset(x = 1.5.dp, y = 1.5.dp)
                .size(dotSize)
                .clip(CircleShape)
                .background(status.dotColor())
                .border(1.8.dp, palette.surface, CircleShape)
        )
    }
}

@Composable
fun PlatformBadgePill(platform: PlatformId) {
    val brand = platform.brandColor()
    Text(
        text = platform.shortLabel,
        fontSize = 10.sp,
        lineHeight = 13.sp,
        fontFamily = ArkSansFamily,
        fontWeight = FontWeight.SemiBold,
        color = brand,
        maxLines = 1,
        modifier = Modifier
            .clip(CircleShape)
            .background(brand.copy(alpha = 0.10f))
            .padding(horizontal = 6.5.dp, vertical = 2.5.dp)
    )
}

fun decodeBase64Image(raw: String?): ImageBitmap? {
    if (raw.isNullOrBlank()) return null
    if (!raw.startsWith("data:") && raw.length < 512 && (raw.contains('/') || raw.contains('.'))) {
        return null
    }
    val part = raw.substringAfter(",", raw)
    return runCatching {
        val bytes = Base64.decode(part, Base64.DEFAULT)
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
    }.getOrNull()
}
