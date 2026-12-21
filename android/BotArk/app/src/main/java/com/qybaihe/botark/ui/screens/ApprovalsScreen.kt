package com.qybaihe.botark.ui.screens

import com.qybaihe.botark.tr
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.VerifiedUser
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.qybaihe.botark.model.DecisionCardFeedback
import com.qybaihe.botark.model.PendingApprovalItem
import com.qybaihe.botark.model.PlatformId
import com.qybaihe.botark.model.SyncedDecision
import com.qybaihe.botark.model.SyncedDecisionOption
import com.qybaihe.botark.ui.components.PlatformBadgePill
import com.qybaihe.botark.ui.components.PlatformIcon
import com.qybaihe.botark.ui.theme.ArkColors
import com.qybaihe.botark.ui.theme.ArkMonoFamily
import com.qybaihe.botark.ui.theme.ArkPalette
import com.qybaihe.botark.ui.theme.ArkSansFamily
import com.qybaihe.botark.viewmodel.BotArkUiState

@Composable
fun ApprovalsScreen(
    state: BotArkUiState,
    onDecide: (PendingApprovalItem, String) -> Unit,
    onDecideDecision: (SyncedDecision, SyncedDecisionOption) -> Unit = { _, _ -> }
) {
    val palette = ArkColors.current
    val useDecisions = state.supportsDecisionInbox
    val standaloneItems = if (useDecisions) state.standalonePendingApprovals else emptyList()
    val visibleCount = if (useDecisions) state.inboxBadgeCount else state.pendingApprovals.size
    val feedbackOnly = if (useDecisions) {
        val pendingIds = state.pendingDecisions.mapTo(hashSetOf()) { it.id }
        state.decisionFeedback.entries.filter { it.key !in pendingIds }.sortedBy { it.key }
    } else {
        emptyList()
    }
    val hasContent = if (useDecisions) {
        state.pendingDecisions.isNotEmpty() || standaloneItems.isNotEmpty() || feedbackOnly.isNotEmpty()
    } else {
        state.pendingApprovals.isNotEmpty()
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(palette.canvas)
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.padding(horizontal = 18.dp, vertical = 12.dp)
        ) {
            Text(
                text = if (useDecisions) tr("决策收件箱") else tr("审批"),
                fontSize = 19.sp,
                fontFamily = ArkSansFamily,
                fontWeight = FontWeight.Bold,
                letterSpacing = (-0.4).sp,
                color = palette.textPrimary
            )
            if (visibleCount > 0) {
                Text(
                    text = visibleCount.toString(),
                    fontSize = 11.sp,
                    fontFamily = ArkMonoFamily,
                    color = Color.White,
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(palette.amber)
                        .padding(horizontal = 7.dp, vertical = 2.dp)
                )
            }
        }

        if (!hasContent) {
            Box(Modifier.fillMaxSize().padding(bottom = 72.dp), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(
                        imageVector = Icons.Rounded.VerifiedUser,
                        contentDescription = null,
                        tint = palette.textTertiary,
                        modifier = Modifier.size(34.dp)
                    )
                    Text(
                        if (useDecisions) tr("暂无待处理决策") else tr("暂无待审批"),
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Medium,
                        color = palette.textSecondary
                    )
                }
            }
        } else {
            LazyColumn(
                contentPadding = PaddingValues(start = 18.dp, end = 18.dp, top = 2.dp, bottom = 88.dp),
                verticalArrangement = Arrangement.spacedBy(11.dp),
                modifier = Modifier.fillMaxSize()
            ) {
                if (useDecisions) {
                    items(state.pendingDecisions, key = { it.id }) { decision ->
                        DecisionCard(
                            decision = decision,
                            botName = state.botName(decision),
                            isBusy = decision.id in state.decidingDecisionIds,
                            submittingOptionId = state.decidingOptionByDecisionId[decision.id],
                            feedback = state.decisionFeedback[decision.id],
                            palette = palette,
                            onChoose = { option -> onDecideDecision(decision, option) }
                        )
                    }
                    items(feedbackOnly, key = { "feedback:${it.key}" }) { entry ->
                        DecisionFeedbackBanner(entry.value, palette)
                    }
                    items(standaloneItems, key = { it.id }) { item ->
                        LegacyApprovalCard(item, palette) { decision -> onDecide(item, decision) }
                    }
                } else {
                    items(state.pendingApprovals, key = { it.id }) { item ->
                        LegacyApprovalCard(item, palette) { decision -> onDecide(item, decision) }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DecisionCard(
    decision: SyncedDecision,
    botName: String,
    isBusy: Boolean,
    submittingOptionId: String?,
    feedback: DecisionCardFeedback?,
    palette: ArkPalette,
    onChoose: (SyncedDecisionOption) -> Unit
) {
    val shape = RoundedCornerShape(18.dp)
    val platform = decision.platform ?: if (decision.source == "hermes") PlatformId.HERMES else PlatformId.META_MUSE
    Column(
        verticalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier
            .fillMaxWidth()
            .shadow(5.dp, shape, ambientColor = Color.Black.copy(alpha = 0.05f))
            .clip(shape)
            .background(palette.surface)
            .border(0.8.dp, palette.hairline, shape)
            .padding(14.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            PlatformIcon(platform, size = 17.dp)
            Text(botName, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = palette.textPrimary)
            Text(
                text = decision.sourceBadge,
                fontSize = 10.sp,
                fontFamily = ArkSansFamily,
                color = palette.textSecondary,
                modifier = Modifier
                    .clip(CircleShape)
                    .background(palette.subtleFill)
                    .padding(horizontal = 6.dp, vertical = 2.dp)
            )
            Spacer(Modifier.weight(1f))
            Text(
                text = elapsedDecisionLabel(decision.createdAt),
                fontSize = 10.5.sp,
                fontFamily = ArkMonoFamily,
                color = palette.textTertiary
            )
        }

        Text(
            text = tr(decision.title),
            fontSize = 14.sp,
            fontFamily = ArkSansFamily,
            fontWeight = FontWeight.SemiBold,
            color = palette.textPrimary
        )

        if (!decision.detail.isNullOrBlank()) {
            Text(
                text = tr(decision.detail),
                fontSize = 11.sp,
                fontFamily = ArkMonoFamily,
                color = palette.textSecondary,
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(palette.subtleFill)
                    .padding(10.dp)
            )
        }

        if (feedback != null) {
            DecisionFeedbackBanner(feedback, palette)
        }

        if (decision.options.isNotEmpty()) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(7.dp),
                verticalArrangement = Arrangement.spacedBy(7.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                decision.options.forEach { option ->
                    DecisionOptionPill(
                        option = option,
                        enabled = !isBusy,
                        showSpinner = isBusy && submittingOptionId == option.id,
                        palette = palette,
                        onClick = { if (!isBusy) onChoose(option) }
                    )
                }
            }
        }
    }
}

@Composable
private fun DecisionOptionPill(
    option: SyncedDecisionOption,
    enabled: Boolean,
    showSpinner: Boolean,
    palette: ArkPalette,
    onClick: () -> Unit
) {
    val style = option.style ?: "default"
    val fill = when (style) {
        "primary" -> palette.ink
        "danger" -> palette.rose.copy(alpha = 0.10f)
        else -> palette.subtleFill
    }
    val fg = when (style) {
        "primary" -> palette.onInk
        "danger" -> palette.rose
        else -> palette.textPrimary
    }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .clip(CircleShape)
            .background(fill)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 5.5.dp)
    ) {
        if (showSpinner) {
            CircularProgressIndicator(
                modifier = Modifier.size(12.dp),
                strokeWidth = 1.6.dp,
                color = fg
            )
            Spacer(Modifier.width(5.dp))
        }
        Text(
            text = tr(option.displayLabel),
            fontSize = 11.5.sp,
            fontFamily = ArkSansFamily,
            fontWeight = FontWeight.SemiBold,
            color = fg.copy(alpha = if (!enabled && !showSpinner) 0.55f else 1f),
            maxLines = 2
        )
    }
}

@Composable
private fun DecisionFeedbackBanner(feedback: DecisionCardFeedback, palette: ArkPalette) {
    val (text, color) = when (feedback) {
        is DecisionCardFeedback.Resolved -> tr("已处理 · ${feedback.optionLabel}") to palette.emerald
        DecisionCardFeedback.AlreadyResolved -> tr("已被处理") to palette.textSecondary
        DecisionCardFeedback.Expired -> tr("已过期") to palette.textSecondary
        is DecisionCardFeedback.Failed -> tr(feedback.message) to palette.rose
    }
    Text(
        text = text,
        fontSize = 11.5.sp,
        fontFamily = ArkSansFamily,
        fontWeight = FontWeight.Medium,
        color = color
    )
}

private fun elapsedDecisionLabel(createdAtMs: Double): String {
    if (createdAtMs <= 0.0) return ""
    val seconds = ((System.currentTimeMillis() - createdAtMs) / 1000.0).coerceAtLeast(0.0)
    return when {
        seconds < 45 -> tr("刚刚")
        seconds < 3600 -> tr("${(seconds / 60).toLong()} 分钟前")
        seconds < 86_400 -> tr("${(seconds / 3600).toLong()} 小时前")
        else -> tr("${(seconds / 86_400).toLong()} 天前")
    }
}

@Composable
private fun LegacyApprovalCard(
    item: PendingApprovalItem,
    palette: ArkPalette,
    onDecide: (String) -> Unit
) {
    val shape = RoundedCornerShape(18.dp)
    Column(
        verticalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier
            .fillMaxWidth()
            .shadow(5.dp, shape, ambientColor = Color.Black.copy(alpha = 0.05f))
            .clip(shape)
            .background(palette.surface)
            .border(0.8.dp, palette.hairline, shape)
            .padding(14.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            PlatformIcon(item.platformId, size = 17.dp)
            Text(item.botName, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = palette.textPrimary)
            PlatformBadgePill(item.platformId)
            Spacer(Modifier.weight(1f))
            if (!item.approval.host.isNullOrBlank()) {
                Text(
                    text = item.approval.host,
                    fontSize = 10.5.sp,
                    fontFamily = ArkMonoFamily,
                    color = palette.textTertiary
                )
            }
        }

        Text(
            text = tr(item.approval.title),
            fontSize = 14.sp,
            fontFamily = ArkSansFamily,
            fontWeight = FontWeight.SemiBold,
            color = palette.textPrimary
        )

        if (!item.approval.detail.isNullOrBlank()) {
            Text(
                text = tr(item.approval.detail),
                fontSize = 11.sp,
                fontFamily = ArkMonoFamily,
                color = palette.textSecondary,
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(palette.subtleFill)
                    .padding(10.dp)
            )
        }

        Row(horizontalArrangement = Arrangement.spacedBy(7.dp), modifier = Modifier.fillMaxWidth()) {
            ApprovalActionPill(tr("允许"), palette.ink, palette.onInk) { onDecide("allow_once") }
            ApprovalActionPill(tr("本次会话"), palette.subtleFill, palette.textPrimary) { onDecide("allow_session") }
            ApprovalActionPill(tr("始终"), palette.subtleFill, palette.textPrimary) { onDecide("allow_always") }
            Spacer(Modifier.weight(1f))
            ApprovalActionPill(tr("拒绝"), palette.rose.copy(alpha = 0.10f), palette.rose) { onDecide("deny") }
        }
    }
}
